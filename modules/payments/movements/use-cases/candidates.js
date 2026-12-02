/**
 * Qué órdenes podrían ser las de un movimiento. Solo SUGIERE: la que vincula es
 * una persona (ver link.js). Determinista a propósito — monto, nombre y cercanía
 * en el tiempo resuelven casi todo, y una sugerencia que se puede explicar
 * (`reasons`) es una que el panel puede mostrar sin que nadie tenga que confiar a
 * ciegas.
 */
import prisma from "../../../../shared/infra/prisma.js";
import { MONEY_EPS, paymentSummary } from "../../../orders/lib/state.js";

const HOUR_MS = 60 * 60 * 1000;
// El cliente transfiere después de pedir, casi nunca antes. La hora de margen hacia
// adelante cubre el que transfiere mientras termina el checkout.
const LOOKBACK_MS = 7 * 24 * HOUR_MS;
const LOOKAHEAD_MS = HOUR_MS;
const SCAN_LIMIT = 200;

const normalize = (text) =>
  String(text ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3);

function sharesName(payerName, orderName) {
  const payer = new Set(normalize(payerName));
  return payer.size > 0 && normalize(orderName).some((token) => payer.has(token));
}

function amountTargets(order, summary) {
  const deposit = order.requiresDeposit
    ? Number(order.depositAmount ?? 0) - summary.paid
    : 0;
  return [summary.pending, summary.pendingByChannel.TRANSFER, deposit].filter(
    (target) => target > MONEY_EPS
  );
}

export async function suggestCandidates({ tenantId, movement, limit = 5 }) {
  const receivedAt = movement.receivedAt.getTime();

  const orders = await prisma.order.findMany({
    where: {
      tenantId,
      status: { not: "CANCELLED" },
      paymentStatus: { notIn: ["PAID_IN_FULL", "APPROVED", "REFUNDED"] },
      createdAt: {
        gte: new Date(receivedAt - LOOKBACK_MS),
        lte: new Date(receivedAt + LOOKAHEAD_MS),
      },
    },
    include: { payments: true, user: { select: { username: true } } },
    orderBy: { createdAt: "desc" },
    take: SCAN_LIMIT,
  });

  const amount = Number(movement.amount);

  return orders
    .map((order) => {
      const summary = paymentSummary(order);
      // Una orden a la que el movimiento no se puede vincular (ya cobrada, o que
      // debe menos de lo que entró) no se sugiere: el botón daría 409.
      if (summary.pending <= MONEY_EPS || amount > summary.pending + MONEY_EPS) return null;

      const reasons = [];
      if (amountTargets(order, summary).some((t) => Math.abs(t - amount) <= MONEY_EPS)) {
        reasons.push("AMOUNT_EXACT");
      }
      if (sharesName(movement.payerName, order.contactName ?? order.user?.username)) {
        reasons.push("NAME");
      }

      const hoursApart = Math.abs(order.createdAt.getTime() - receivedAt) / HOUR_MS;
      const score =
        (reasons.includes("AMOUNT_EXACT") ? 100 : 0) +
        (reasons.includes("NAME") ? 30 : 0) -
        hoursApart / 24;

      return {
        score,
        reasons,
        pending: summary.pending,
        order: {
          id: order.id,
          contactName: order.contactName ?? order.user?.username ?? null,
          total: order.total,
          status: order.status,
          paymentStatus: order.paymentStatus,
          paymentMethod: order.paymentMethod,
          createdAt: order.createdAt,
        },
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ score, ...candidate }) => candidate);
}
