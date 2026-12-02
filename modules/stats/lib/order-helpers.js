import { roundQuantity } from "../../../shared/domain/sale-unit.js";

/** Determina si una orden debe considerarse venta cerrada para analytics. */
export const isCompletedOrder = (order) => order.status === "COMPLETED";

/**
 * Suma las cantidades de todos los items de una orden.
 *
 * Ojo con leerlo como "unidades": desde que cada producto declara su unidad de venta
 * esto suma peras con manzanas (12 kg + 18 u. dan "30"). Sigue sirviendo como tamaño
 * relativo de un pedido, que es para lo único que se usa.
 */
export const getOrderUnits = (order) =>
  roundQuantity(order.orderItems.reduce((total, item) => total + item.quantity, 0));

/** Obtiene el total de ingresos de ordenes completadas. */
export const sumCompletedRevenue = (orders) =>
  orders.reduce(
    (total, order) => total + (isCompletedOrder(order) ? order.total : 0),
    0
  );

/** Obtiene el total de unidades vendidas en ordenes completadas. */
export const sumCompletedUnits = (orders) =>
  orders.reduce(
    (total, order) => total + (isCompletedOrder(order) ? getOrderUnits(order) : 0),
    0
  );
