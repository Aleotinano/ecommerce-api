import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { isPastReady, readyColumns } from "../../../shared/domain/prep-time.js";
import { orderItemsInclude } from "../lib/query.js";

export function assertReadyInFuture(ready) {
  if (ready && isPastReady(ready)) {
    throw createError(
      "La fecha en que va a estar listo ya pasó",
      "ESTIMATED_READY_IN_PAST",
      400
    );
  }
}

/**
 * Corrige para cuándo va a estar listo un pedido que ya se está preparando, o la borra
 * con `null`. No deja fila en el historial a propósito: la última fila es la que marca
 * desde cuándo está en su estado (`statusChangedAt`), y correr la fecha no lo cambia.
 */
export async function updateEstimatedReady({ tenantId, orderId, estimatedReady }) {
  assertReadyInFuture(estimatedReady);

  const { count } = await prisma.order.updateMany({
    where: { id: orderId, tenantId, status: "PROCESSING" },
    data: readyColumns(estimatedReady),
  });

  const order = await prisma.order.findFirst({
    where: { id: orderId, tenantId },
    ...orderItemsInclude,
  });

  if (!order) throw createError("Orden no encontrada", "ORDER_NOT_FOUND", 404);
  if (count === 0) {
    throw createError(
      "La fecha solo se puede cambiar mientras el pedido se está preparando",
      "ORDER_NOT_IN_PRODUCTION",
      409
    );
  }

  return order;
}
