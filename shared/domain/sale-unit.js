/**
 * En qué unidad se vende un producto: cómo se escribe, de a cuánto se suma y si
 * admite decimales. Módulo PURO: no toca la base ni la red, igual que `price.js`.
 *
 * Es un ROTULADOR, no un conversor. No existe "pasar de kilos a gramos" acá, y no
 * existe a propósito: hay UNA unidad canónica por dimensión y la cantidad lleva los
 * decimales. Medio kilo es `0.5` con `KG`, no `500` con `GRAM` — tener las dos formas
 * significaba que el mismo peso se podía escribir de dos maneras y el sistema solo
 * representaba una.
 */

/** El enum de Prisma, para validar y para recorrerlo. Ver `SaleUnit`. */
export const SALE_UNITS = [
  "UNIT",
  "DOZEN",
  "PACK",
  "PORTION",
  "KG",
  "LITER",
  "METER",
];

/** Lo que hacían todos los productos hasta esta columna, y lo único que admite un COMBO. */
export const DEFAULT_SALE_UNIT = "UNIT";

/**
 * Las que se miden y por lo tanto admiten decimales. Las demás se CUENTAN: no existe
 * media remera ni media docena de docenas. Es la lista que decide si `quantity` tiene
 * que ser entero, y por eso vive acá y no repartida por cada service.
 */
const CONTINUOUS_SALE_UNITS = ["KG", "LITER", "METER"];

/** Máximo de decimales de una cantidad: el gramo, el mililitro y el milímetro. */
export const QUANTITY_DECIMALS = 3;

/**
 * Medio gramo. Gemelo de `MONEY_EPS` (modules/orders/lib/state.js) y por el mismo motivo:
 * es tolerancia de `Float`, no una regla de negocio. Sin esto, un 2.9999999999999996
 * armado de sumar 1,5 + 1,5 pierde el escalón de promo de "3 o más".
 */
export const QTY_EPS = 0.0005;

/**
 * El único lugar donde el enum se vuelve palabra. Abreviado y tal como va PEGADO a
 * un número ("1,5 kg", "2 u."), porque ese es el 100% de los usos: la carta, el
 * carrito y el mensaje de WhatsApp. El back se lo manda al front ya resuelto
 * (`saleUnitLabel`) para que no haya una segunda copia diciendo otra cosa de la
 * misma fila. Un test verifica que cubra TODO el enum leyendo `schema.prisma`.
 */
export const SALE_UNIT_LABELS = {
  UNIT: "u.",
  DOZEN: "doc.",
  PACK: "pack",
  PORTION: "porción",
  KG: "kg",
  LITER: "L",
  METER: "m",
};

/**
 * De a cuánto se suma en la UI. Un producto por unidad va de a 1; uno por kilo, de a
 * un cuarto. Sale de acá y viaja al front (`saleUnitStep`) para que el panel y la
 * tienda no armen cada uno su propia tabla y terminen sumando distinto.
 *
 * Es una PISTA DE UI, no una regla: el backend NO exige que la cantidad sea múltiplo
 * del paso. Una venta de mostrador de 1,37 kg salida de una balanza es legítima y
 * tiene que entrar.
 */
export const SALE_UNIT_STEPS = {
  UNIT: 1,
  DOZEN: 1,
  PACK: 1,
  PORTION: 1,
  KG: 0.25,
  LITER: 0.25,
  METER: 0.1,
};

/**
 * El rótulo de la unidad. Cae al de `UNIT` ante cualquier cosa rara —y no a `null`
 * como hace `shiftLabel`— porque acá no existe el estado "sin unidad": la columna es
 * NOT NULL y un producto que no declara nada se vende por unidad. Devolver `null`
 * obligaría a cada consumidor a branchear por un caso que no puede pasar.
 */
export function saleUnitLabel(unit) {
  return SALE_UNIT_LABELS[unit] ?? SALE_UNIT_LABELS[DEFAULT_SALE_UNIT];
}

/** De a cuánto suma la UI. Mismo criterio de fallback que `saleUnitLabel`. */
export function saleUnitStep(unit) {
  return SALE_UNIT_STEPS[unit] ?? SALE_UNIT_STEPS[DEFAULT_SALE_UNIT];
}

/** Si la unidad se mide (admite decimales) o se cuenta (exige entero). */
export function isContinuous(unit) {
  return CONTINUOUS_SALE_UNITS.includes(unit);
}

/**
 * Si esta cantidad es válida para esta unidad. Una unidad que se cuenta exige entero;
 * una que se mide acepta hasta `QUANTITY_DECIMALS`. No mira el paso a propósito (ver
 * `SALE_UNIT_STEPS`).
 */
export function isValidQuantity(quantity, unit) {
  if (!Number.isFinite(quantity) || quantity <= 0) return false;
  if (!isContinuous(unit)) return Number.isInteger(quantity);
  return roundQuantity(quantity) === quantity;
}

/**
 * Lanza si la cantidad no aplica a la unidad del producto. Vive acá y no en Zod porque
 * la regla depende del PRODUCTO (su `saleUnit`) y un schema no lo conoce — mismo reparto
 * que ya tenía `variantId` en el carrito. Recibe el `createError` del caller para no
 * arrastrar `shared/utils/error.js` a un módulo que se testea sin nada alrededor.
 */
export function assertValidQuantity(quantity, product, createError) {
  const unit = product?.saleUnit ?? DEFAULT_SALE_UNIT;
  if (isValidQuantity(quantity, unit)) return;

  const error = createError(
    isContinuous(unit)
      ? `La cantidad de "${product?.name ?? "el producto"}" admite hasta ${QUANTITY_DECIMALS} decimales`
      : `"${product?.name ?? "El producto"}" se vende por ${saleUnitLabel(unit)}: la cantidad tiene que ser un número entero`,
    "INVALID_QUANTITY",
    400
  );
  error.details = { productId: product?.id ?? null, saleUnit: unit, solicitado: quantity };
  throw error;
}

/**
 * Redondea una cantidad al gramo. Gemelo de `roundMoney` (shared/domain/price.js) y por el
 * mismo motivo: `Float` arrastra error, y una cantidad con 17 decimales se multiplica
 * por un precio y ensucia un total.
 */
export function roundQuantity(quantity) {
  const factor = 10 ** QUANTITY_DECIMALS;
  return Math.round(quantity * factor) / factor;
}

/**
 * "1,5 kg", "2 u." — la cantidad con su unidad, para imprimir en una línea. Los
 * decimales se escriben con coma porque el destino es un mensaje de WhatsApp y una
 * carta en castellano, no un JSON.
 */
export function formatQuantity(quantity, unit) {
  const value = roundQuantity(quantity);
  const text = Number.isInteger(value) ? String(value) : String(value).replace(".", ",");
  return `${text} ${saleUnitLabel(unit)}`;
}
