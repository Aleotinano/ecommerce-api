/**
 * Vencimiento de pedidos que nadie aceptó. Lo corre `scripts/expire-orders.js`
 * desde el cron del host: el proyecto no tiene scheduler dentro del proceso.
 */
import prisma from "../../../shared/infra/prisma.js";
import { logger } from "../../../shared/infra/logger.js";
import { DEFAULT_EXPIRY_HOURS, EXPIRABLE_ORIGINS, expiryDate } from "../lib/expiry.js";
import { updateOrderStatus } from "./update-status.js";

const log = logger.child({ module: "expire-orders" });

/**
 * Cancela los pedidos en `NEW`, sin aceptar y sin ningún cobro, que superaron el
 * vencimiento de su tenant. Uno con plata anotada no se toca: cancelarlo dejaría
 * un cobro sin devolver que nadie va a ver. Uno con un comprobante sin confirmar
 * tampoco: es plata que quizás entró y que falta mirar.
 *
 * Idempotente: una segunda corrida no encuentra nada que ya haya cancelado.
 *
 * @param {object} [p]
 * @param {Date}    [p.now]
 * @param {boolean} [p.dryRun] solo cuenta, no cancela
 * @returns {Promise<{ found: number, expired: number[], failed: Array }>}
 */
export async function expireStaleOrders({ now = new Date(), dryRun = false } = {}) {
  // Se trae lo que tiene al menos 1 h (el mínimo configurable) y se filtra por el
  // vencimiento de cada tenant acá: son pocos pedidos y evita una query por tenant.
  const candidates = await prisma.order.findMany({
    where: {
      status: "NEW",
      origin: { in: EXPIRABLE_ORIGINS },
      reviewedById: null,
      createdAt: { lt: new Date(now.getTime() - 60 * 60 * 1000) },
      payments: { none: {} },
      receipts: { none: { deletedAt: null } },
    },
    select: {
      id: true,
      tenantId: true,
      createdAt: true,
      tenant: { select: { config: { select: { orderExpiryHours: true, workDays: true } } } },
    },
    orderBy: { createdAt: "asc" },
  });

  const stale = candidates.filter(
    (order) => expiryDate(order.createdAt, order.tenant.config) <= now
  );

  if (dryRun) return { found: stale.length, expired: [], failed: [] };

  const expired = [];
  const failed = [];

  for (const order of stale) {
    const hours = order.tenant.config?.orderExpiryHours ?? DEFAULT_EXPIRY_HOURS;
    try {
      await updateOrderStatus({
        tenantId: order.tenantId,
        orderId: order.id,
        status: "CANCELLED",
        trigger: "AUTO",
        note: `Vencido: nadie lo aceptó en ${hours} h`,
      });
      expired.push(order.id);
    } catch (err) {
      // Uno que falla no frena al resto: se reintenta en la próxima corrida.
      log.warn({ err, orderId: order.id }, "no se pudo vencer el pedido");
      failed.push({ orderId: order.id, code: err.code ?? null });
    }
  }

  return { found: stale.length, expired, failed };
}
