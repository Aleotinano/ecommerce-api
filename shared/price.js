import { roundQuantity } from "./sale-unit.js";

/** Redondea un monto a 2 decimales (el modelo usa Float). */
export const roundMoney = (n) => Math.round(n * 100) / 100;

/**
 * Lo que sale una línea: su precio unitario por su cantidad, redondeado.
 *
 * Existe como helper —y no como un `price * quantity` suelto en cada lugar— porque hay
 * NUEVE sitios que calculan esto: el total de la orden, cuatro respuestas HTTP, el
 * Excel, dos acumuladores de estadísticas y el texto de WhatsApp. Mientras `quantity`
 * fue entero daba igual: todos arrastraban el mismo número crudo y coincidían por
 * casualidad. Con cantidad fraccionada (0,1 kg a $24.000 da 2400.0000000000005) el
 * redondeo deja de ser cosmético, y si un solo sitio redondeara distinto que el total,
 * los subtotales de una pantalla dejarían de sumar lo que se cobró.
 */
export const lineSubtotal = (price, quantity) => roundMoney(price * quantity);

/**
 * Precio efectivo de una línea, según el tipo de producto (`Product.type`):
 * - COMBO: `product.price` (precio fijo del combo).
 * - PRODUCTO / SERVICIO: `variant.price` (autoritativo — todo PRODUCTO tiene siempre
 *   una variante, nunca hay fallback a nivel producto). `null` si por algún motivo no
 *   se resolvió ninguna variante (ver `resolveVariantForProduct`).
 */
export function getProductPrice(variant, product) {
  if (product?.type === "COMBO") {
    return product.price ?? null;
  }
  return variant?.price ?? null;
}

/**
 * Stock efectivo de una línea, según el tipo de producto. `null` = no hay stock que
 * validar ni descontar:
 * - COMBO: `null` — no tiene stock propio, se valida/descuenta sobre los componentes
 *   elegidos (ver modules/catalog/combos/combos.service.js, services/orders/internal/pricing.js).
 * - SERVICIO: `null` — lo que se vende es un turno, no una unidad de inventario. La
 *   columna `ProductVariant.stock` de sus variantes existe (es NOT NULL) pero no
 *   significa nada: queda en 0 y nadie la lee.
 * - PRODUCTO: `variant.stock`.
 */
export function resolveProductStock(product, variant) {
  if (product?.type === "COMBO" || product?.type === "SERVICIO") {
    return null;
  }
  // Redondeado al gramo porque el stock es Float y se descuenta de a poco: restar 0,1
  // diez veces de 1 kg no deja 0 sino 1.39e-16, y ese resto fantasma hace que un
  // producto agotado siga contestando "hay stock". El descuento en la base sigue siendo
  // el valor exacto (ver decrementLineStock): acá se redondea para LEER, no para vender.
  return roundQuantity(variant?.stock ?? 0);
}

/**
 * Resuelve qué `ProductVariant` de un `product` ya cargado (con `variants`) aplica a
 * una línea: la indicada por `variantId` si viene, o la principal (`isDefault`) si
 * no — así una línea sin elección explícita (ej. "agregar al carrito" sin abrir el
 * picker) sigue funcionando igual que antes para un producto sin opciones reales.
 * `null` si no se encuentra (ej. producto sin ninguna variante todavía — estado
 * transitorio de un alta en 2 pasos). No aplica a COMBO (no tiene variantes propias).
 */
export function resolveVariantForProduct(product, variantId) {
  const variants = product?.variants ?? [];
  if (variantId != null) {
    return variants.find((v) => v.id === variantId) ?? null;
  }
  return variants.find((v) => v.isDefault) ?? null;
}
