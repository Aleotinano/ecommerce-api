/**
 * Lo que pasa entre que el pedido se asigna y que el cadete lo rinde: la salida de
 * la vuelta, el «no estaba» y sus dos resoluciones, la entrega y su «Deshacer», y
 * la ubicación. Ninguna mueve `OrderStatus`: el estado de reparto se deriva
 * (services/orders/delivery-state.js), y cada guard sale de su tabla de acciones.
 *
 * Todo lo puede marcar el panel. El repartidor, desde «Mis envíos», marca un
 * subconjunto y solo sobre lo suyo: eso es el `actor` (ver `courierActor`).
 */
import prisma from "../../../shared/prisma.js";
import { createError } from "../../../shared/error.js";
import { coordsFromMapsUrl } from "../../../shared/maps-url.js";
import { invalidateProductsCache } from "../../../modules/catalog/products/products.service.js";
import { paymentSummary } from "../state.js";
import { assertDeliveryAction, assertRunCanDepart } from "../delivery-state.js";
import { orderItemsInclude } from "../internal/query.js";
import { resolvePaymentChannel } from "../internal/payment-ledger.js";
import { decrementLineStock, restoreLineStock, stockLinesOf } from "../internal/stock.js";
import {
  lockCourier,
  lockOrders,
  nextPosition,
  pendingRunFor,
  touchRun,
} from "../internal/delivery-runs.js";

const deliveryInclude = {
  ...orderItemsInclude.include,
  courier: { select: { id: true, name: true, phone: true } },
};

/**
 * Quién aprieta. El panel actúa sobre todo el tenant; el repartidor, solo sobre
 * sus pedidos y sus vueltas. Lo de otro cadete le da el MISMO 404 que algo que
 * no existe: un 403 le confirmaría que ese pedido está ahí.
 *
 * `userId` es la cuenta que apretó. En la entrega no se guarda para el
 * repartidor: `deliveredById` es de un usuario del panel, y el CHECK
 * `Order_delivered_check` exige null con `deliveredBy: "COURIER"`.
 */
export const staffActor = (userId = null) => ({ type: "STAFF", userId, courierId: null });

export const courierActor = ({ courierId, userId }) => ({ type: "COURIER", userId, courierId });

const scopeOf = (actor) => (actor.courierId ? { courierId: actor.courierId } : {});

const CLEAR_ATTEMPT = {
  attemptFailedAt: null,
  attemptFailedReason: null,
  retryQueuedAt: null,
};

/**
 * La orden bloqueada y releída adentro de la `tx`, o 404 si no es del tenant (o
 * del repartidor). El filtro va DESPUÉS del bloqueo: una reasignación que
 * termine mientras se espera ya se ve en esta lectura.
 */
async function lockedOrder(tx, { tenantId, orderId, actor = staffActor() }) {
  await lockOrders(tx, tenantId, [orderId]);

  const order = await tx.order.findFirst({
    where: { id: orderId, tenantId, ...scopeOf(actor) },
    include: deliveryInclude,
  });

  if (!order) {
    throw createError("Orden no encontrada", "ORDER_NOT_FOUND", 404);
  }

  return order;
}

/**
 * Sale la vuelta ENTERA: es lo que hace el cadete, y marcarlo pedido por pedido
 * era tres clicks para decir una sola cosa. Lo que se le asigne después cae en
 * su próxima vuelta.
 */
export async function departRun({ tenantId, runId, actor = staffActor() }) {
  return prisma.$transaction(async (tx) => {
    const found = await tx.deliveryRun.findFirst({
      where: { id: runId, tenantId, ...scopeOf(actor) },
      select: { courierId: true },
    });

    if (!found) {
      throw createError("La vuelta no existe", "RUN_NOT_FOUND", 404);
    }

    await lockCourier(tx, found.courierId);

    const run = await tx.deliveryRun.findUnique({ where: { id: runId } });
    const active = await tx.order.count({
      where: {
        tenantId,
        deliveryRunId: runId,
        deliveredAt: null,
        status: { notIn: ["COMPLETED", "CANCELLED"] },
      },
    });

    assertRunCanDepart(run, active);

    const now = new Date();
    return tx.deliveryRun.update({
      where: { id: runId },
      data: { departedAt: now, departedById: actor.userId, lastEventAt: now },
    });
  });
}

/** «No estaba»: queda en camino, pidiendo que alguien decida qué hacer con él. */
export async function markFailed({ tenantId, orderId, reason = null, actor = staffActor() }) {
  return prisma.$transaction(async (tx) => {
    const order = await lockedOrder(tx, { tenantId, orderId, actor });
    assertDeliveryAction(order, "fail");

    const now = new Date();
    await touchRun(tx, order.deliveryRunId, now);

    return tx.order.update({
      where: { id: orderId },
      data: {
        attemptFailedAt: now,
        attemptFailedReason: reason?.trim() || null,
        retryQueuedAt: null,
      },
      include: deliveryInclude,
    });
  });
}

/** «Reintentar al final»: sigue en esta vuelta, después de las demás paradas. */
export async function queueRetry({ tenantId, orderId, actor = staffActor() }) {
  return prisma.$transaction(async (tx) => {
    const order = await lockedOrder(tx, { tenantId, orderId, actor });
    assertDeliveryAction(order, "retry");

    const now = new Date();
    await touchRun(tx, order.deliveryRunId, now);

    return tx.order.update({
      where: { id: orderId },
      data: {
        retryQueuedAt: now,
        runPosition: await nextPosition(tx, order.deliveryRunId),
      },
      include: deliveryInclude,
    });
  });
}

/** «Dejar para la próxima»: vuelve a «Por salir», con el mismo cadete. */
export async function postponeDelivery({ tenantId, orderId, actor = staffActor() }) {
  return prisma.$transaction(async (tx) => {
    const order = await lockedOrder(tx, { tenantId, orderId, actor });
    assertDeliveryAction(order, "postpone");

    await lockCourier(tx, order.courierId);
    await touchRun(tx, order.deliveryRunId);

    const next = await pendingRunFor(tx, {
      tenantId,
      courierId: order.courierId,
      actorId: actor.userId,
    });

    return tx.order.update({
      where: { id: orderId },
      data: {
        ...CLEAR_ATTEMPT,
        deliveryRunId: next.id,
        runPosition: await nextPosition(tx, next.id),
      },
      include: deliveryInclude,
    });
  });
}

/**
 * «¿Cómo pagó?». Solo se pregunta si queda algo por cobrar y la orden no es
 * MIXED, donde cada parte viaja por su vía pactada. Sin respuesta, el canal
 * pactado; y si no hay uno que derivar, el 400 de siempre en vez de adivinar.
 */
function collectedViaFor(order, channel) {
  const { pending } = paymentSummary(order);
  if (pending <= 0 || order.paymentMethod === "MIXED") return null;

  return resolvePaymentChannel(order, channel);
}

/**
 * Entregado ≠ completado: solo se sella. La plata entra a la caja cuando el cadete
 * la rinde. El stock, en cambio, baja ACÁ: la mercadería ya se fue, y esperar a la
 * rendición dejaba al catálogo vendiendo algo que no está.
 */
export async function markDelivered({ tenantId, orderId, channel, actor = staffActor() }) {
  const { order, stockDecremented } = await prisma.$transaction(async (tx) => {
    const current = await lockedOrder(tx, { tenantId, orderId, actor });
    assertDeliveryAction(current, "deliver");

    const collectedVia = collectedViaFor(current, channel);

    if (!current.stockCommittedAt) {
      for (const line of stockLinesOf(current)) {
        await decrementLineStock(tx, line);
      }
    }

    const now = new Date();
    await touchRun(tx, current.deliveryRunId, now);

    const updated = await tx.order.update({
      where: { id: orderId },
      data: {
        ...CLEAR_ATTEMPT,
        deliveredAt: now,
        deliveredById: actor.type === "STAFF" ? actor.userId : null,
        deliveredBy: actor.type,
        collectedVia,
        stockCommittedAt: current.stockCommittedAt ?? now,
      },
      include: deliveryInclude,
    });

    return { order: updated, stockDecremented: !current.stockCommittedAt };
  });

  if (stockDecremented) await invalidateProductsCache(tenantId);

  return order;
}

/** «Deshacer»: vuelve a «En camino» mientras la plata no se rindió. */
export async function undoDelivery({ tenantId, orderId, actor = staffActor() }) {
  const { order, stockRestored } = await prisma.$transaction(async (tx) => {
    const current = await lockedOrder(tx, { tenantId, orderId, actor });
    assertDeliveryAction(current, "undoDeliver");

    if (current.stockCommittedAt) {
      for (const line of stockLinesOf(current)) {
        await restoreLineStock(tx, line);
      }
    }

    await touchRun(tx, current.deliveryRunId);

    const updated = await tx.order.update({
      where: { id: orderId },
      data: {
        deliveredAt: null,
        deliveredById: null,
        deliveredBy: null,
        collectedVia: null,
        stockCommittedAt: null,
      },
      include: deliveryInclude,
    });

    return { order: updated, stockRestored: !!current.stockCommittedAt };
  });

  if (stockRestored) await invalidateProductsCache(tenantId);

  return order;
}

/**
 * «Actualizar ubicación» desde un link de Maps. Si el link trae coordenadas se
 * guardan; si no (los cortos de «Compartir» no las traen sin seguir el redirect,
 * y acá no se sigue ninguno), las viejas se BORRAN: el link nuevo existe porque
 * las viejas estaban mal, y dejarlas pondría el pin en el lugar equivocado.
 *
 * El envío NO se recotiza: `deliveryFee` es lo pactado con el cliente.
 */
export async function updateLocation({ tenantId, orderId, addressMapsUrl }) {
  return prisma.$transaction(async (tx) => {
    const order = await lockedOrder(tx, { tenantId, orderId });
    assertDeliveryAction(order, "updateLocation");

    const coords = coordsFromMapsUrl(addressMapsUrl);

    return tx.order.update({
      where: { id: orderId },
      data: {
        addressMapsUrl,
        addressLat: coords?.lat ?? null,
        addressLng: coords?.lng ?? null,
      },
      include: deliveryInclude,
    });
  });
}
