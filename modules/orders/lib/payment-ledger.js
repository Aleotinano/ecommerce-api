/**
 * El libro de cobros: cómo se anota la plata que entra y qué consecuencias tiene
 * sobre la orden. Los cinco métodos de `use-cases/payments.js` son atajos sobre
 * `applyPayments`; acá está la única escritura de `OrderPayment` del dominio
 * (la otra vive en `updateOrderStatus`, para el cobro al completar).
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";
import { recordOrderPayments } from "../../_frozen/cash-register/order-payments.js";
import {
  derivePaymentStatus,
  paymentSummary,
  pendingByChannel,
} from "./state.js";
import { orderItemsInclude } from "./query.js";
import { lockOrders } from "./delivery-runs.js";

/**
 * Corazón del cobro: anota filas en el libro (`OrderPayment`), deja la orden
 * consistente. **Todo en una sola transacción**, que es
 * lo que hace que no exista el estado intermedio "cobré pero no lo registré".
 *
 * Los dos pasos van juntos a propósito:
 *   1. las filas del cobro,
 *   2. `paymentStatus` recalculado DESDE esas filas (la columna es un cache, ver
 *      `derivePaymentStatus`) más los sellos que traiga el caller.
 *
 * Cobrar no mueve `status`: con el cobro hecho, el panel habilita "Preparar".
 *
 * Qué cobrar lo decide `plan` con la orden ya bloqueada y releída: decidirlo con
 * una lectura anterior dejaba que dos confirmaciones simultáneas vieran la misma
 * deuda y la anotaran dos veces.
 *
 * @param {Function} p.plan   `(order) => ({ entries, extraData? })`. Acá van también
 *                            los guards: si lanza, no se escribe nada.
 *                            `entries` son las filas a crear `[{ kind, channel,
 *                            amount, note? }]`, y puede venir vacío: confirmar algo
 *                            ya cobrado no duplica la fila, pero igual sella y
 *                            reevalúa. `extraData`, los campos a sellar en la orden.
 * @param {number[]} [p.linkReceiptIds] comprobantes que respaldan ESTE cobro (ver
 *                            modules/orders/order-receipts.service.js). Se enlazan adentro de la
 *                            misma transacción: "lo cobré" y "esto es lo que miré
 *                            para darlo por cobrado" entran juntos o no entran.
 * @param {Function} [p.afterCreate] `(tx, creadas) => Promise` — para el caller que
 *                            tiene que atar el cobro a algo suyo sin dejar ventana
 *                            entre las dos escrituras (el movimiento de cuenta que lo
 *                            originó, ver modules/payments/movements/use-cases/link.js). Si lanza, no
 *                            queda nada: ni el cobro ni la caja.
 */
export async function applyPayments({
  tenantId,
  orderId,
  actorId,
  plan,
  linkReceiptIds = [],
  afterCreate,
}) {
  return prisma.$transaction(async (tx) => {
    await lockOrders(tx, tenantId, [orderId]);

    const order = await tx.order.findFirst({
      where: { id: orderId, tenantId },
      include: { payments: true },
    });

    if (!order) {
      throw createError("Orden no encontrada", "ORDER_NOT_FOUND", 404);
    }

    const { entries, extraData = {} } = plan(order);

    // `createManyAndReturn` y no `createMany` porque la caja necesita el `id` de
    // cada fila: es lo que hace que un cobro no pueda anotarse dos veces en el
    // arqueo (ver `recordOrderPayments`).
    const creadas = entries.length
      ? await tx.orderPayment.createManyAndReturn({
          data: entries.map((entry) => ({
            tenantId,
            orderId,
            kind: entry.kind,
            channel: entry.channel,
            amount: roundMoney(Number(entry.amount)),
            note: entry.note ?? null,
            confirmedById: actorId ?? null,
          })),
        })
      : [];

    // Adentro de esta transacción a propósito: con la caja habilitada y sin turno
    // abierto esto lanza, y el cobro NO queda sellado.
    if (creadas.length) {
      await recordOrderPayments(tx, { tenantId, orderId, payments: creadas, actorId });
    }

    // El comprobante queda apuntando a la fila del libro que respalda. Si el monto
    // dio 0 no se creó ninguna fila (la transferencia ya estaba cubierta por la
    // seña, por ejemplo): ahí el comprobante se queda colgado de la ORDEN con
    // `orderPaymentId: null`, que es lo correcto — hay evidencia, pero no hay un
    // cobro nuevo al cual atarla.
    if (creadas.length && linkReceiptIds.length) {
      await tx.orderReceipt.updateMany({
        where: { id: { in: linkReceiptIds }, tenantId, orderId },
        data: { orderPaymentId: creadas[0].id },
      });
    }

    if (afterCreate) await afterCreate(tx, creadas);

    const payments = await tx.orderPayment.findMany({ where: { orderId } });

    return tx.order.update({
      where: { id: orderId },
      data: { ...extraData, paymentStatus: derivePaymentStatus(order, payments) },
      ...orderItemsInclude,
    });
  });
}

/**
 * Por qué vía entró la plata. Se deriva del método pactado cuando no hay
 * ambigüedad; con `MIXED` —o con una orden que todavía no tiene método definido,
 * el estado normal de un pedido del bot sin revisar— hay que decirlo.
 *
 * Adivinar acá es lo que después hace que un arqueo no cierre y nadie sepa por
 * qué, así que se prefiere un 400 explícito antes que un canal inventado.
 */
export function resolvePaymentChannel(order, explicit) {
  if (explicit) return explicit;
  if (order.paymentMethod === "CASH") return "CASH";
  if (order.paymentMethod === "TRANSFER") return "TRANSFER";

  throw createError(
    "Falta indicar por qué vía entró la plata (efectivo o transferencia)",
    "PAYMENT_CHANNEL_REQUIRED",
    400
  );
}

/**
 * Filas necesarias para dar por saldada una orden: **lo que falta**, repartido por
 * vía. Devuelve `[]` si ya estaba cobrada (confirmar de nuevo no duplica el cobro).
 *
 * Con `MIXED` sale una fila por cada vía que todavía deba plata. Si el desglose no
 * alcanza a cubrir el remanente —montos viejos que no cierran contra el total— se
 * cae al canal indicado explícitamente, y si no vino, al 400 de
 * `resolvePaymentChannel`. Nunca se inventa la vía.
 *
 * **`channel` acota el cobro a UNA vía, pero solo en `MIXED`.** Es el caso del panel
 * que cobra la parte en efectivo y deja la transferencia esperando el comprobante. En
 * el resto de los métodos `channel` sigue siendo lo que siempre fue —el fallback para
 * resolver por dónde entró la plata—: en una orden `CASH` "cobrá el efectivo" y
 * "cobrá todo" son lo mismo, y una orden sin método pactado (las del bot) no espera
 * nada por ninguna vía, así que acotar ahí dejaría un cobro en cero.
 */
export function buildSettlementEntries(order, channel) {
  const { pending } = paymentSummary(order);
  if (pending <= 0) return [];

  if (order.paymentMethod === "MIXED") {
    const falta = pendingByChannel(order);
    const entries = [];

    if (falta.CASH > 0 && channel !== "TRANSFER") {
      entries.push({ kind: "PAYMENT", channel: "CASH", amount: falta.CASH });
    }
    if (falta.TRANSFER > 0 && channel !== "CASH") {
      entries.push({ kind: "PAYMENT", channel: "TRANSFER", amount: falta.TRANSFER });
    }
    if (entries.length) return entries;

    // Pidieron una vía que ya no debe nada: no hay nada que cobrar. Sin este corte
    // se caería al `return` de abajo, que cobraría el remanente de la OTRA vía por
    // el canal equivocado — plata bien cobrada, anotada donde no va, y un arqueo
    // que no cierra.
    if (channel) return [];
  }

  return [
    {
      kind: "PAYMENT",
      channel: resolvePaymentChannel(order, channel),
      amount: pending,
    },
  ];
}
