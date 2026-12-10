/**
 * Descuento de stock de una orden, al pasar a producción. Vive aparte porque es el único punto
 * del dominio que ESCRIBE en el catálogo, y su forma —un UPDATE condicional— es lo
 * que cierra la sobreventa por carrera.
 */
import { createError } from "../../../shared/utils/error.js";

/**
 * Líneas que representan stock REAL: para un combo, sus hijos (los componentes
 * elegidos); para una línea normal, ella misma. El combo-padre nunca tiene stock
 * propio, y un servicio tampoco: su variante tiene `variantId` (se pricea como un
 * producto) pero descontarle stock haría fallar la orden al completarla. Espera
 * `orderItems` con el include de `orderItemsInclude`.
 */
export function stockLinesOf(order) {
  return order.orderItems
    .filter((item) => item.product?.type !== "SERVICIO")
    .flatMap((item) => (item.childItems?.length ? item.childItems : [item]));
}

// Stock real a validar/descontar al completar: siempre en ProductVariant.stock (todo
// PRODUCTO tiene su variantId ya resuelto desde `priceItems`/`cart.add`). COMBO no
// debería llegar acá (sus childItems ya reemplazan la línea padre en `stockLinesOf`)
// — no tiene `variantId`, así que esta función es un no-op para esa línea si por
// algún motivo llegara.
export async function decrementLineStock(tx, line) {
  if (line.variantId == null) return;

  // Decremento condicional atómico: la fila solo baja si al momento del UPDATE
  // todavía hay stock suficiente (`stock >= quantity` en el WHERE). Es lo que
  // cierra la sobreventa por carrera: un chequeo previo sobre el snapshot leído
  // fuera de la transacción dejaba pasar dos COMPLETED simultáneos. Si `count`
  // es 0, no había stock -> se lanza y la transacción entera hace rollback.
  const { count } = await tx.productVariant.updateMany({
    where: { id: line.variantId, stock: { gte: line.quantity } },
    data: { stock: { decrement: line.quantity } },
  });

  if (count === 0) {
    const error = createError(
      "Stock insuficiente para la orden",
      "INSUFFICIENT_STOCK",
      409
    );
    error.details = {
      productId: line.productId,
      variant: line.variantId,
      solicitado: line.quantity,
    };
    throw error;
  }
}

/** La vuelta atrás de `decrementLineStock`: deshacer una entrega devuelve la mercadería. */
export async function restoreLineStock(tx, line) {
  if (line.variantId == null) return;

  await tx.productVariant.update({
    where: { id: line.variantId },
    data: { stock: { increment: line.quantity } },
  });
}
