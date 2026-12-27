import { VARIANT_PRODUCT_TYPES } from "../../../../shared/domain/service-booking.js";

// Filtro de atributos de variante (pares key->valor del catálogo del tenant, ej:
// {"color":"#fff"} o {"sabor":"chocolate"}). Se usa tanto para decidir qué productos
// matchean como para qué variantes incluir en la respuesta. Cada par se traduce a un
// filtro JSON path de Postgres sobre `ProductVariant.attributes` (match exacto,
// case-sensitive — mismo contrato que tenían las columnas color/size).
export const buildVariantAttributeFilter = (attributes = {}) => {
  const filter = { isActive: true };
  const entries = Object.entries(attributes);
  if (entries.length) {
    filter.AND = entries.map(([key, value]) => ({
      attributes: { path: [key], equals: value },
    }));
  }
  return filter;
};

// Sin `NOT IN` a secas: en SQL un `categoryId` NULL no pasa un NOT IN y los
// productos sin categoría desaparecerían.
export const outsideHiddenCategories = (hiddenIds) =>
  hiddenIds.length
    ? { OR: [{ categoryId: null }, { categoryId: { notIn: hiddenIds } }] }
    : null;

// Solo PRODUCTO tiene stock: un COMBO o un SERVICIO no se agotan.
export const IN_STOCK = {
  OR: [
    { type: { not: "PRODUCTO" } },
    { variants: { some: { isActive: true, stock: { gt: 0 } } } },
  ],
};

export const buildPriceRange = ({ minPrice, maxPrice }) => {
  const range = {};
  if (minPrice !== undefined) range.gte = minPrice;
  if (maxPrice !== undefined) range.lte = maxPrice;
  return Object.keys(range).length ? range : null;
};

// Construye el WHERE de producto por tipo: PRODUCTO/SERVICIO resuelven precio/atributos
// contra ProductVariant (siempre tienen >=1); COMBO contra `Product.price` (su precio
// fijo, no tiene atributos de variante).
export const buildProductWhere = ({ base, attributes, minPrice, maxPrice }) => {
  const where = { ...base };
  const attributeFilter = buildVariantAttributeFilter(attributes);
  const hasAttributeFilter = Object.keys(attributes ?? {}).length > 0;
  const priceRange = buildPriceRange({ minPrice, maxPrice });
  const and = [];

  if (hasAttributeFilter) {
    and.push({ type: { in: VARIANT_PRODUCT_TYPES }, variants: { some: attributeFilter } });
  }

  if (priceRange) {
    and.push({
      OR: [
        // PRODUCTO/SERVICIO: precio de alguna variante activa (que además matchee el
        // filtro de atributos si hay).
        {
          type: { in: VARIANT_PRODUCT_TYPES },
          variants: { some: { ...attributeFilter, price: priceRange } },
        },
        // COMBO: precio fijo del combo. No aplica si hay filtro de atributos (un
        // combo no tiene atributos de variante).
        ...(hasAttributeFilter ? [] : [{ type: "COMBO", price: priceRange }]),
      ],
    });
  }

  if (and.length) {
    where.AND = and;
  }

  return { where, attributeFilter };
};
