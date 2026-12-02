/**
 * La rendición de un cadete: la plata de lo que entregó entra al negocio, y recién
 * ahí las órdenes se completan. Parcial en cualquier momento —rinde lo entregado
 * hasta ahora—, o al terminar.
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";
import { invalidateProductsCache } from "../../catalog/products/products.service.js";
import {
  recordSettlementDifference,
  settlementSession,
} from "../../_frozen/cash-register/settlement-difference.js";
import { MONEY_EPS } from "../state.js";
import { collectionOf } from "../delivery-state.js";
import { orderItemsInclude } from "../internal/query.js";
import { completeOrderInTx } from "../internal/complete.js";
import { lockOrders } from "../internal/delivery-runs.js";
import { sendStatusEmail } from "../internal/notify.js";
import { TENANT_NAME_SELECT, tenantDisplayName } from "../../tenants/tenant-name.js";

/**
 * Lo que el cadete tiene entregado y sin rendir. Lo lee también «Mis envíos»: lo
 * que el repartidor ve que debe es lo que la rendición le va a pedir.
 */
export function unsettledWhere(tenantId, courierId) {
  return {
    tenantId,
    courierId,
    deliveredAt: { not: null },
    courierSettlementId: null,
    status: { notIn: ["COMPLETED", "CANCELLED"] },
  };
}

async function findCourier(client, { tenantId, courierId }) {
  const courier = await client.courier.findFirst({
    where: { id: courierId, tenantId },
    select: { id: true, name: true },
  });

  if (!courier) {
    throw createError("El repartidor no existe", "COURIER_NOT_FOUND", 404);
  }

  return courier;
}

function loadUnsettled(client, { tenantId, courierId }) {
  return client.order.findMany({
    where: unsettledWhere(tenantId, courierId),
    include: {
      ...orderItemsInclude.include,
      user: { select: { email: true } },
      tenant: { select: TENANT_NAME_SELECT },
    },
    orderBy: [{ deliveredAt: "asc" }, { id: "asc" }],
  });
}

/** Cada orden con lo que trae por vía, y los dos totales contra los que se cuenta. */
function summarize(orders) {
  let expectedCash = 0;
  let transferTotal = 0;

  const lines = orders.map((order) => {
    const collect = collectionOf(order);
    expectedCash = roundMoney(expectedCash + collect.CASH);
    transferTotal = roundMoney(transferTotal + collect.TRANSFER);

    return {
      id: order.id,
      contactName: order.contactName,
      addressText: order.addressText,
      total: order.total,
      paymentMethod: order.paymentMethod,
      collectedVia: order.collectedVia,
      deliveredAt: order.deliveredAt,
      deliveredBy: order.deliveredBy,
      deliveredById: order.deliveredById,
      cash: collect.CASH,
      transfer: collect.TRANSFER,
      // La rendición CONFIRMA las transferencias que declaró el cadete: el
      // comprobante lo manda el cliente por WhatsApp y lo mira el admin. Cuántos
      // hay cargados es lo único que el paso necesita para mostrarlo; no se exige.
      receiptsCount: order._count?.receipts ?? 0,
    };
  });

  return { orders: lines, expectedCash, transferTotal };
}

/** El paso de la rendición, antes de confirmar: qué se rinde y cuánto se espera. */
export async function previewSettlement({ tenantId, courierId }) {
  const courier = await findCourier(prisma, { tenantId, courierId });
  const orders = await loadUnsettled(prisma, { tenantId, courierId });

  return { courier, ...summarize(orders) };
}

function sameIds(a, b) {
  const key = (ids) => [...new Set(ids)].sort((x, y) => x - y).join(",");
  return key(a) === key(b);
}

/**
 * Confirma la rendición. Todo o nada, en una transacción: las órdenes se
 * completan (cobro al libro y a la caja), queda el `CourierSettlement` con los
 * montos firmados y, si hay diferencia, su movimiento en el turno.
 *
 * `orderIds` son las órdenes que el admin tenía en pantalla. Si mientras tanto se
 * entregó —o se deshizo— alguna, el conjunto cambió y la cuenta que hizo ya no es
 * la de la base: 409 en vez de rendir algo que no vio.
 *
 * Con la caja prendida y sin turno no escribe nada (409 del turno). Con la caja
 * apagada, solo cierra: la diferencia queda firmada en la rendición y en ningún
 * otro lado.
 */
export async function settleCourier({
  tenantId,
  courierId,
  orderIds,
  receivedCash,
  note = null,
  actorId = null,
}) {
  const courier = await findCourier(prisma, { tenantId, courierId });

  const result = await prisma.$transaction(async (tx) => {
    // Se bloquean las pedidas Y las que la base dice que tocan: una entrega nueva
    // que llegue durante la rendición espera, y la relectura de abajo ya la ve.
    const candidates = await tx.order.findMany({
      where: unsettledWhere(tenantId, courierId),
      select: { id: true },
    });
    await lockOrders(tx, tenantId, [...new Set([...orderIds, ...candidates.map((o) => o.id)])]);

    const orders = await loadUnsettled(tx, { tenantId, courierId });

    if (!orders.length) {
      throw createError("El repartidor no tiene entregas sin rendir", "NOTHING_TO_SETTLE", 409);
    }

    const current = orders.map((order) => order.id);
    if (!sameIds(current, orderIds)) {
      const error = createError(
        "Las entregas del repartidor cambiaron: revisá la rendición de nuevo",
        "SETTLEMENT_OUT_OF_DATE",
        409
      );
      error.details = { orderIds: current };
      throw error;
    }

    const { expectedCash, transferTotal } = summarize(orders);
    const received = roundMoney(Number(receivedCash));
    const difference = roundMoney(received - expectedCash);
    const cleanNote = note?.trim() || null;

    if (Math.abs(difference) >= MONEY_EPS && !cleanNote) {
      const error = createError(
        "Contá qué pasó con la diferencia de rendición",
        "SETTLEMENT_NOTE_REQUIRED",
        400
      );
      error.details = { expectedCash, receivedCash: received, difference };
      throw error;
    }

    const session = await settlementSession(tx, tenantId);

    const settlement = await tx.courierSettlement.create({
      data: {
        tenantId,
        courierId,
        expectedCash,
        transferTotal,
        receivedCash: received,
        difference,
        note: cleanNote,
        cashSessionId: session?.id ?? null,
        createdById: actorId,
      },
    });

    const now = new Date();
    const completed = [];
    let stockDecremented = false;

    for (const order of orders) {
      const confirmsTransfer = collectionOf(order).TRANSFER > 0;

      const done = await completeOrderInTx(tx, {
        tenantId,
        order,
        changedById: actorId,
        note: `Rendición #${settlement.id} de ${courier.name}`,
        // MIXED no guarda «¿Cómo pagó?»: cada parte va por su vía pactada.
        channel: order.paymentMethod === "MIXED" ? undefined : (order.collectedVia ?? undefined),
        paymentNote: `Rendición #${settlement.id}`,
        extraData: {
          courierSettlementId: settlement.id,
          ...(confirmsTransfer && {
            transferConfirmedAt: now,
            transferConfirmedById: actorId,
          }),
        },
      });

      completed.push({ order: done.order, source: order });
      stockDecremented ||= done.stockDecremented;
    }

    if (session) {
      await recordSettlementDifference(tx, {
        tenantId,
        sessionId: session.id,
        settlement,
        courierName: courier.name,
        actorId,
      });
    }

    return { settlement, completed, stockDecremented };
  });

  // Solo una orden entregada por el camino viejo llega acá sin el stock ya bajado.
  if (result.stockDecremented) await invalidateProductsCache(tenantId);

  for (const { order, source } of result.completed) {
    await sendStatusEmail({
      orderId: order.id,
      status: "COMPLETED",
      email: source.user?.email,
      tenantName: tenantDisplayName(source.tenant),
    });
  }

  return {
    settlement: result.settlement,
    courier,
    orders: result.completed.map(({ order }) => order),
  };
}
