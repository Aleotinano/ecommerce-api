/**
 * Cuándo vence un pedido que nadie aceptó. Lo comparten el cron que los cancela y el
 * link de Mercado Pago, que no puede seguir abierto después de que el pedido venció.
 */

// El default de la columna, para un tenant que todavía no tiene fila de config.
export const DEFAULT_EXPIRY_HOURS = 24;

// Las que carga la casa ya nacen aceptadas, y las del bot quedan afuera porque el
// bot nunca se probó con un modelo real: solo vencen las de la tienda.
export const EXPIRABLE_ORIGINS = ["STORE"];

/**
 * @param {object} order con `payments` cargado
 * @param {number|null} [expiryHours] `TenantConfig.orderExpiryHours`
 * @returns {Date|null} `null` si el pedido no vence solo: ya se aceptó, tiene un
 *   cobro anotado o no es de la tienda
 */
export function orderExpiresAt(order, expiryHours) {
  const expires =
    order.status === "NEW" &&
    EXPIRABLE_ORIGINS.includes(order.origin) &&
    order.reviewedById == null &&
    order.payments.length === 0;

  if (!expires) return null;

  return new Date(order.createdAt.getTime() + (expiryHours ?? DEFAULT_EXPIRY_HOURS) * 60 * 60 * 1000);
}
