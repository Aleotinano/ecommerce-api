/**
 * Cambio de estado pedido a mano (o por el webhook de MercadoPago). Fuera de acá,
 * `Order.status` solo lo escribe la rendición de un cadete, que completa con la
 * misma `completeOrderInTx`.
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { invalidateProductsCache } from "../../catalog/products/products.service.js";
import {
  assertAccepted,
  assertCanProduce,
  assertTransferSettled,
  assertTransition,
  needsAcceptance,
  PRODUCTION_STATUSES,
} from "../lib/state.js";
import { decrementLineStock, restoreLineStock, stockLinesOf } from "../lib/stock.js";
import { getStatusMeta } from "../lib/statuses.js";
import { orderItemsInclude } from "../lib/query.js";
import { completeOrderInTx } from "../lib/complete.js";
import { sendStatusEmail } from "../lib/notify.js";
import { estimateReady, prepTimeOf, readyColumns } from "../../../shared/domain/prep-time.js";
import { assertReadyInFuture } from "./estimated-ready.js";
import { getWorkDays } from "./reads.js";
import { TENANT_NAME_SELECT, tenantDisplayName } from "../../tenants/lib/tenant-name.js";

/**
 * Cambio de estado PEDIDO A MANO (o por el webhook de MercadoPago). Las
 * precondiciones ya no viven acá: las resuelve `modules/orders/lib/state.js`, que
 * es el mismo módulo que consulta el panel. Esta función valida la transición,
 * aplica los efectos (stock, cache, mail) y registra el historial.
 *
 * Mover una orden del cliente a producción la ACEPTA: si `changedById` es una
 * persona, se sellan `reviewedById`/`reviewedAt` en el mismo update (ver
 * `needsAcceptance`). Sin persona (el webhook) y sin aceptación previa, rebota.
 *
 * @param {string} [p.trigger="MANUAL"] quién lo pidió, para el historial:
 *   MANUAL (una persona) o GATEWAY (el webhook de MercadoPago).
 * @param {{ date: string, time: string|null }|null} [p.estimatedReady] para cuándo va a
 *   estar listo, solo al pasar a PROCESSING. Sin mandarlo se calcula con el tiempo de
 *   producción del pedido; `null` lo deja sin fecha.
 */
export async function updateOrderStatus({
  tenantId,
  orderId,
  status,
  extraData = {},
  changedById = null,
  note = null,
  trigger = "MANUAL",
  estimatedReady,
}) {
  if (status === "PROCESSING") assertReadyInFuture(estimatedReady);

  const order = await prisma.order.findFirst({
    where: { id: orderId, tenantId },
    include: {
      ...orderItemsInclude.include,
      user: { select: { id: true, username: true, email: true } },
      tenant: { select: TENANT_NAME_SELECT },
    },
  });

  if (!order) {
    throw createError("Orden no encontrada", "ORDER_NOT_FOUND", 404);
  }

  // Pedir el estado que la orden ya tiene no es un error: es un doble click.
  // Se responde la orden sin registrar nada, igual que siempre.
  if (order.status === status) {
    return order;
  }

  assertTransition(order, status);

  if (status === "COMPLETED") assertTransferSettled(order);

  // Guard de "bueno para producir". CANCELLED queda libre: siempre se puede
  // cancelar. El detalle de qué se exige está en `modules/orders/lib/state.js`,
  // que es la misma fuente que consulta el panel para saber qué falta ANTES de
  // apretar el botón.
  let acceptance = {};
  if (PRODUCTION_STATUSES.includes(status)) {
    if (changedById == null) assertAccepted(order);
    assertCanProduce(order);
    if (needsAcceptance(order)) {
      acceptance = { reviewedById: changedById, reviewedAt: new Date() };
    }
  }
  extraData = { ...extraData, ...acceptance };

  if (status === "PROCESSING") {
    const ready =
      estimatedReady !== undefined ? estimatedReady : await defaultReady(tenantId, order);
    extraData = { ...extraData, ...readyColumns(ready) };
  }

  // La plata de una orden en reparto entra por la rendición del cadete, que es la
  // que sabe cuánto trajo en la mano. Completarla desde acá la metería en la caja
  // sin pasar por esa cuenta, y el cadete después «rendiría» algo ya cobrado.
  if (status === "COMPLETED" && order.deliveryRunId != null) {
    throw createError(
      "La orden está en reparto: se completa al recibir la rendición del repartidor",
      "ORDER_IN_DELIVERY_RUN",
      409
    );
  }

  // Cancelar una entregada dejaría el stock descontado y la plata en la calle sin
  // nadie que la rinda. Primero se deshace la entrega.
  if (status === "CANCELLED" && order.deliveredAt) {
    throw createError(
      "La orden ya se entregó: deshacé la entrega antes de cancelarla",
      "ORDER_ALREADY_DELIVERED",
      409
    );
  }

  // No hace falta pasarle un canal a `completeOrderInTx`: `assertCanProduce` ya
  // corrió recién y `FULFILLMENT_INCOMPLETE` bloquea cualquier orden sin
  // `paymentMethod`, así que acá el canal siempre es derivable.
  // El stock baja cuando la orden entra a producción, no al entregarla: desde que
  // la casa acepta, esa mercadería está comprometida y el catálogo no puede seguir
  // vendiéndola. Una orden que se cancela después devuelve lo que había tomado.
  const commitsStock =
    PRODUCTION_STATUSES.includes(status) && !order.stockCommittedAt;
  const releasesStock = status === "CANCELLED" && Boolean(order.stockCommittedAt);

  const { updated, stockChanged } = await prisma.$transaction(async (tx) => {
    if (commitsStock) {
      for (const line of stockLinesOf(order)) {
        await decrementLineStock(tx, line);
      }
      extraData = { ...extraData, stockCommittedAt: new Date() };
    }

    if (releasesStock) {
      for (const line of stockLinesOf(order)) {
        await restoreLineStock(tx, line);
      }
      extraData = { ...extraData, stockCommittedAt: null };
    }

    if (status === "COMPLETED") {
      const done = await completeOrderInTx(tx, {
        tenantId,
        order: commitsStock
          ? { ...order, stockCommittedAt: extraData.stockCommittedAt }
          : order,
        changedById,
        note,
        trigger,
        extraData,
      });
      return { updated: done.order, stockChanged: commitsStock };
    }

    const result = await tx.order.update({
      where: { id: orderId },
      data: { ...extraData, status },
      ...orderItemsInclude,
    });

    await tx.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: order.status,
        toStatus: status,
        // Sin nota propia va la del catálogo (modules/orders/lib/statuses.js). Antes
        // ese default lo mandaba el panel en cada PATCH: una tabla de textos del
        // dominio viviendo en el cliente, y que el bot y los scripts no tenían
        // —sus transiciones quedaban con el timeline mudo.
        note: note ?? getStatusMeta(status).historyNote,
        changedById,
        trigger,
      },
    });

    return { updated: result, stockChanged: commitsStock || releasesStock };
  });

  // El catálogo cacheado (`prod:*`, TTL 180 s) quedaría mostrando stock viejo — y
  // con `showOutOfStock=false` eso es un producto agotado que el cliente sigue
  // viendo. Mismo criterio que el resto de las escrituras: invalidar en el write.
  if (stockChanged) {
    await invalidateProductsCache(tenantId);
  }

  await sendStatusEmail({
    orderId,
    status,
    email: order.user?.email,
    tenantName: tenantDisplayName(order.tenant),
  });

  return updated;
}

async function defaultReady(tenantId, order) {
  const prepTime = prepTimeOf(order);
  if (!prepTime) return null;

  return estimateReady(prepTime, { workDays: await getWorkDays({ tenantId }) });
}
