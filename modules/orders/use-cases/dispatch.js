/**
 * NO es un cambio de `OrderStatus` — es ortogonal a READY (ver el comentario de
 * `Order.courierId` en prisma/schema.prisma). Por eso vive en su propio
 * use-case y no dentro de `update-status.js`: ese valida transiciones de
 * estado, esto asigna un repartidor, y mezclarlos dejaría colar un `courierId`
 * sin la validación que le corresponde (que el repartidor exista, del tenant,
 * y esté activo).
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { assertAccepted, assertCanProduce } from "../lib/state.js";
import { assertDeliveryAction } from "../lib/delivery-state.js";
import { orderItemsInclude } from "../lib/query.js";
import {
  lockCourier,
  lockOrders,
  nextPosition,
  pendingRunFor,
} from "../lib/delivery-runs.js";

const dispatchInclude = {
  ...orderItemsInclude.include,
  tenant: { select: { name: true, config: { select: { currency: true } } } },
  // El controller arma el link de wa.me a partir de `order.courier`
  // (buildCourierWhatsappBlock) — sin esto la respuesta traería el id pero no
  // el nombre/teléfono, y el link saldría null.
  courier: { select: { id: true, name: true, phone: true } },
};

/**
 * Asignar = entrar en la vuelta «por salir» del cadete, al final. Si el cadete ya
 * está en la calle, eso es su PRÓXIMA vuelta: el pedido no se sube a un viaje que
 * ya arrancó.
 */
export async function dispatchOrder({ tenantId, orderId, courierId, actorId = null }) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, tenantId },
    include: dispatchInclude,
  });

  if (!order) {
    throw createError("Orden no encontrada", "ORDER_NOT_FOUND", 404);
  }

  // El `tenantId` en el `where` es el guard de aislamiento del módulo: sin él,
  // un admin podría asignar SU orden al repartidor de OTRO tenant, y el link
  // de wa.me le mandaría el domicilio de un cliente ajeno a un teléfono ajeno.
  const courier = await prisma.courier.findFirst({ where: { id: courierId, tenantId } });
  if (!courier) {
    throw createError("El repartidor no existe", "COURIER_NOT_FOUND", 404);
  }
  if (!courier.isActive) {
    throw createError("El repartidor está inactivo", "COURIER_INACTIVE", 409);
  }

  if (order.fulfillmentMethod !== "DELIVERY") {
    throw createError("La orden no es de envío a domicilio", "ORDER_NOT_DELIVERY", 409);
  }

  if (order.status === "COMPLETED") {
    throw createError(
      "No se puede modificar una orden completada",
      "ORDER_ALREADY_COMPLETED",
      409
    );
  }
  if (order.status === "CANCELLED") {
    throw createError(
      "No se puede modificar una orden cancelada",
      "ORDER_ALREADY_CANCELLED",
      409
    );
  }

  // Mismo guard que exige `PATCH → PROCESSING/READY/COMPLETED`: despachar un
  // pedido que ni fue revisado, o cuya seña no entró, es peor que producirlo.
  // Se reusa el motor en vez de escribir condiciones nuevas.
  assertAccepted(order);
  assertCanProduce(order);

  // Preparar es lo que descuenta el stock y deja el historial: asignar una Nueva la
  // mandaba a la calle sin ninguna de las dos cosas.
  if (order.status === "NEW") {
    throw createError(
      "Primero hay que preparar la orden",
      "ORDER_NOT_IN_PRODUCTION",
      409
    );
  }

  // Lo entregado ya no se reasigna: la plata la tiene quien lo entregó.
  assertDeliveryAction(order, "assign");

  // Reasignar al mismo repartidor es un doble click: se responde sin escribir,
  // igual que el doble click de `updateOrderStatus`. A otro repartidor
  // distinto SÍ se permite y pisa el sello — reemplazar a quien no arrancó por
  // otro es un caso real, y con la orden todavía no entregada no hay stock ni
  // plata de por medio.
  if (order.courierId === courierId && order.deliveryRunId != null) {
    return { order, courier };
  }

  const updated = await prisma.$transaction(async (tx) => {
    // Primero la orden y después el cadete, en el mismo orden que el resto de las
    // acciones de reparto (use-cases/delivery.js): al revés, dos acciones cruzadas
    // se esperan entre sí para siempre. Y se revalida contra lo releído: entre la
    // lectura de arriba y el lock, la pudieron haber entregado.
    await lockOrders(tx, tenantId, [orderId]);
    const current = await tx.order.findUnique({
      where: { id: orderId },
      include: { deliveryRun: { select: { departedAt: true } } },
    });
    assertDeliveryAction(current, "assign");

    await lockCourier(tx, courierId);
    const run = await pendingRunFor(tx, { tenantId, courierId, actorId });

    return tx.order.update({
      where: { id: orderId },
      data: {
        courierId,
        dispatchedAt: new Date(),
        dispatchedById: actorId,
        deliveryRunId: run.id,
        runPosition: await nextPosition(tx, run.id),
        // El «no estaba» era del cadete anterior: el nuevo arranca de cero.
        attemptFailedAt: null,
        attemptFailedReason: null,
        retryQueuedAt: null,
      },
      include: dispatchInclude,
    });
  });

  return { order: updated, courier };
}
