/**
 * Completar una orden ADENTRO de la transacción del caller. Existe aparte de
 * `updateOrderStatus` porque la rendición de un cadete completa varias órdenes y
 * anota su diferencia en la caja en UNA transacción, y `$transaction` no se anida.
 */
import { roundMoney } from "../../../shared/domain/price.js";
import { recordOrderPayments } from "../../_frozen/cash-register/order-payments.js";
import { derivePaymentStatus, paymentSummary } from "./state.js";
import { getStatusMeta } from "./statuses.js";
import { orderItemsInclude } from "./query.js";
import { decrementLineStock, stockLinesOf } from "./stock.js";
import { buildSettlementEntries } from "./payment-ledger.js";

/**
 * @param {object} tx
 * @param {object} p
 * @param {object} p.order    cargada con `orderItemsInclude` (líneas y libro)
 * @param {string} [p.channel] vía por la que entró TODO lo que faltaba, si no fue la
 *   pactada: lo que contestó el cadete en «¿Cómo pagó?» o quien completa en el panel
 * @param {string} [p.paymentNote] nota de las filas del libro que se creen
 * @param {object} [p.extraData] campos de la orden a sellar en el mismo update
 * @returns {Promise<{ order: object, stockDecremented: boolean }>}
 */
export async function completeOrderInTx(
  tx,
  {
    tenantId,
    order,
    changedById = null,
    note = null,
    trigger = "MANUAL",
    channel,
    paymentNote = "Cobro registrado al completar la orden",
    extraData = {},
  }
) {
  const orderId = order.id;

  // Lo normal es que el stock ya haya bajado al aceptar la orden o al entregarla
  // el despacho (`stockCommittedAt`). Esto cubre al caller que completa sin pasar
  // por ninguno de los dos, como la rendición de una orden vieja.
  const stockDecremented = !order.stockCommittedAt;
  if (stockDecremented) {
    for (const line of stockLinesOf(order)) {
      await decrementLineStock(tx, line);
    }
  }

  // Entregar es cobrar: una orden que se completa sin nada pendiente en el libro
  // dejaba la plata sin registrar (típico del efectivo, donde no hay ninguna
  // confirmación previa que la anote) y esa plata no iba a aparecer en el arqueo
  // de Caja. `buildSettlementEntries` devuelve lo que FALTA, repartido por vía,
  // y `[]` si ya estaba saldada — así una orden cobrada antes no se cobra dos
  // veces, y las de MercadoPago no se tocan.
  const { pending } = paymentSummary(order);
  const owed =
    channel && pending > 0
      ? [{ kind: "PAYMENT", channel, amount: pending }]
      : buildSettlementEntries(order);
  const settlement = owed.map((entry) => ({ ...entry, note: paymentNote }));

  if (settlement.length) {
    const creadas = await tx.orderPayment.createManyAndReturn({
      data: settlement.map((entry) => ({
        tenantId,
        orderId,
        kind: entry.kind,
        channel: entry.channel,
        amount: roundMoney(Number(entry.amount)),
        note: entry.note,
        confirmedById: changedById,
      })),
    });

    await recordOrderPayments(tx, {
      tenantId,
      orderId,
      payments: creadas,
      actorId: changedById,
    });
  }

  // Se relee el libro (en vez de razonar sobre `settlement`) por el mismo
  // motivo que en `applyPayments`: `paymentStatus` es un cache de lo que hay
  // escrito, no de lo que este caller creía que iba a escribir.
  const payments = settlement.length
    ? await tx.orderPayment.findMany({ where: { orderId } })
    : order.payments;

  const updated = await tx.order.update({
    where: { id: orderId },
    data: {
      ...extraData,
      status: "COMPLETED",
      paymentStatus: derivePaymentStatus(order, payments),
      ...(settlement.length
        ? { paymentConfirmedById: changedById, paymentConfirmedAt: new Date() }
        : {}),
    },
    ...orderItemsInclude,
  });

  const transition = await tx.orderStatusHistory.create({
    data: {
      orderId,
      fromStatus: order.status,
      toStatus: "COMPLETED",
      note: note ?? getStatusMeta("COMPLETED").historyNote,
      changedById,
      trigger,
    },
  });

  return { order: updated, stockDecremented, settlement, statusChangedAt: transition.createdAt };
}
