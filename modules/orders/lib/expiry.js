/**
 * Cuándo vence un pedido que nadie aceptó. Lo comparten el cron que los cancela y el
 * link de Mercado Pago, que no puede seguir abierto después de que el pedido venció.
 */

import { ALL_WORK_DAYS } from "../../../shared/domain/prep-time.js";

// El default de la columna, para un tenant que todavía no tiene fila de config.
export const DEFAULT_EXPIRY_HOURS = 24;

// Las que carga la casa ya nacen aceptadas, y las del bot quedan afuera porque el
// bot nunca se probó con un modelo real: solo vencen las de la tienda.
export const EXPIRABLE_ORIGINS = ["STORE"];

const nextMidnight = (date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);

/**
 * Cuándo se cumplen las horas para aceptar un pedido. Solo corren en los días de trabajo:
 * uno del sábado a la noche no puede vencer un domingo en que el local está cerrado.
 *
 * @param {Date} createdAt
 * @param {{ orderExpiryHours?: number|null, workDays?: number[]|null }|null} [config]
 * @returns {Date}
 */
export function expiryDate(createdAt, config) {
  const workDays = config?.workDays?.length ? config.workDays : ALL_WORK_DAYS;
  let left = (config?.orderExpiryHours ?? DEFAULT_EXPIRY_HOURS) * 60 * 60 * 1000;
  let cursor = new Date(createdAt);

  for (;;) {
    const midnight = nextMidnight(cursor);
    if (workDays.includes(cursor.getDay())) {
      const available = midnight.getTime() - cursor.getTime();
      if (left <= available) return new Date(cursor.getTime() + left);
      left -= available;
    }
    cursor = midnight;
  }
}

/**
 * @param {object} order con `payments` cargado, y el conteo de comprobantes si los hay
 * @param {object|null} [config] `TenantConfig`, con `orderExpiryHours` y `workDays`
 * @returns {Date|null} `null` si el pedido no vence solo: ya se aceptó, tiene un
 *   cobro o un comprobante, o no es de la tienda
 */
export function orderExpiresAt(order, config) {
  const expires =
    order.status === "NEW" &&
    EXPIRABLE_ORIGINS.includes(order.origin) &&
    order.reviewedById == null &&
    order.payments.length === 0 &&
    (order._count?.receipts ?? 0) === 0;

  if (!expires) return null;

  return expiryDate(order.createdAt, config);
}
