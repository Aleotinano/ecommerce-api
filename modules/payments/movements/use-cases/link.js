/**
 * Vincular un movimiento a una orden: la transferencia que entró pasa a ser un
 * cobro de esa orden.
 *
 * No es un `confirmTransfer` con otro nombre. Aquel registra que una persona MIRÓ
 * el banco y dio la plata por buena; acá la plata ya está probada por el
 * movimiento, y lo que decide la persona es solo DE QUÉ ORDEN es. Por eso el monto
 * no se elige: es el del movimiento.
 */
import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";
import { roundMoney } from "../../../../shared/domain/price.js";
import { MONEY_EPS, paymentSummary } from "../../../orders/lib/state.js";
import { applyPayments } from "../../../orders/lib/payment-ledger.js";

const notLinkable = (status) =>
  createError(
    status === "LINKED"
      ? "Ese movimiento ya está vinculado a una orden"
      : "Ese movimiento está ignorado: restauralo antes de vincularlo",
    "MOVEMENT_NOT_LINKABLE",
    409,
    { status }
  );

/**
 * Qué fila del libro sale y qué sellos se ponen. Los sellos dicen "esto quedó
 * cubierto", así que solo se ponen si el movimiento efectivamente lo cubre: una
 * transferencia parcial no puede sellar la seña ni la transferencia entera.
 */
function planFor(order, amount, actorId) {
  const summary = paymentSummary(order);
  const now = new Date();
  const paidAfter = summary.paid + amount;
  const settles = paidAfter + MONEY_EPS >= summary.total;

  const depositAmount = Number(order.depositAmount ?? 0);
  const depositPending =
    order.requiresDeposit && depositAmount > 0 && summary.paid + MONEY_EPS < depositAmount;

  // Si la transferencia salda la orden entera, es un cobro, aunque faltara la seña:
  // el cliente pagó todo de una y anotarlo como seña sería mentir sobre qué pagó.
  const kind = depositPending && !settles ? "DEPOSIT" : "PAYMENT";
  const extraData = {};

  if (depositPending && paidAfter + MONEY_EPS >= depositAmount) {
    extraData.depositConfirmedById = actorId;
    extraData.depositConfirmedAt = now;
  }

  if (
    ["TRANSFER", "MIXED"].includes(order.paymentMethod) &&
    !order.transferConfirmedAt &&
    summary.byChannel.TRANSFER + amount + MONEY_EPS >= summary.expected.TRANSFER
  ) {
    extraData.transferConfirmedById = actorId;
    extraData.transferConfirmedAt = now;
  }

  if (settles) {
    extraData.paymentConfirmedById = actorId;
    extraData.paymentConfirmedAt = now;
  }

  return { kind, extraData, pending: summary.pending };
}

export async function linkMovement({ tenantId, movementId, orderId, actorId }) {
  const movement = await prisma.accountMovement.findFirst({
    where: { id: movementId, tenantId },
  });

  if (!movement) {
    throw createError("Movimiento no encontrado", "MOVEMENT_NOT_FOUND", 404);
  }
  if (movement.status !== "UNMATCHED") throw notLinkable(movement.status);

  const order = await prisma.order.findFirst({
    where: { id: orderId, tenantId },
    include: { payments: true },
  });

  if (!order) {
    throw createError("Orden no encontrada", "ORDER_NOT_FOUND", 404);
  }
  if (order.status === "CANCELLED") {
    throw createError(
      "No se puede cobrar una orden cancelada",
      "ORDER_ALREADY_CANCELLED",
      409
    );
  }

  const amount = roundMoney(movement.amount);
  const { kind, extraData, pending } = planFor(order, amount, actorId);

  // Es también lo que evita contar dos veces una transferencia que alguien ya había
  // confirmado a mano: esa orden ya no debe nada, así que no entra.
  if (amount > pending + MONEY_EPS) {
    throw createError(
      pending <= MONEY_EPS
        ? "Esa orden ya está cobrada"
        : "La transferencia es mayor a lo que falta cobrar de esa orden",
      "MOVEMENT_EXCEEDS_PENDING",
      409,
      { pending, amount }
    );
  }

  return applyPayments({
    tenantId,
    order,
    actorId,
    entries: [
      {
        kind,
        channel: "TRANSFER",
        amount,
        note: `Mercado Pago ${movement.externalId}`,
      },
    ],
    extraData,
    // El `status: "UNMATCHED"` del where es el guard de verdad: el chequeo de arriba
    // corre fuera de la transacción, y dos personas pueden vincular el mismo
    // movimiento a la vez. La segunda no encuentra fila y se lleva el 409, con su
    // cobro deshecho junto con todo lo demás.
    afterCreate: async (tx, [payment]) => {
      const { count } = await tx.accountMovement.updateMany({
        where: { id: movement.id, tenantId, status: "UNMATCHED" },
        data: {
          status: "LINKED",
          orderId: order.id,
          orderPaymentId: payment.id,
          linkedById: actorId,
          linkedAt: new Date(),
        },
      });

      if (count !== 1) throw notLinkable("LINKED");
    },
  });
}
