import { COLOR_PALETTE, normalizeHex } from "../../../../shared/domain/color-names.js";
import { createError } from "../../../../shared/utils/error.js";

export const normalizeValue = (value) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

/** Un código que todavía es valor (el que escribe un seed) sirve como su propio tono. */
const knownColor = (value) =>
  normalizeHex(value) ??
  COLOR_PALETTE.find(({ name }) => normalizeValue(name) === normalizeValue(value))?.hex ??
  null;

/**
 * El tono de un color que no lo trae: el que ya tiene en otra categoría del comercio, el
 * de la paleta o, si el valor es un código, ese código.
 */
export async function findColor(client, { attributeId, value }) {
  const rows = await client.categoryAttributeValue.findMany({
    where: { attributeId, color: { not: null } },
    select: { value: true, color: true },
    orderBy: { id: "asc" },
  });
  const same = rows.find((row) => normalizeValue(row.value) === normalizeValue(value));
  return same?.color ?? knownColor(value);
}

export const missingColor = (value) =>
  createError(
    `Elegí el tono de "${value}"`,
    "INVALID_ATTRIBUTE_VALUE",
    400,
    { value }
  );

/** El nombre de un código suelto: el de su lista si ya está, o el de la paleta. */
export function nameForHex(hex, rows) {
  const listed = rows.find((row) => row.color === hex);
  if (listed) return listed.value;
  const named = COLOR_PALETTE.find((entry) => entry.hex === hex);
  if (!named) return hex;
  return rows.some((row) => normalizeValue(row.value) === normalizeValue(named.name))
    ? hex
    : named.name;
}

/**
 * Suma `colors` a cada variante: el tono de sus atributos de color, por key. Dos
 * categorías pueden tener un «Rojo» distinto, por eso se resuelve por producto.
 */
export async function withVariantColors(client, { tenantId, products, loadIndex }) {
  const colorKeys = await client.tenantAttribute.findMany({
    where: { tenantId, type: "COLOR" },
    select: { id: true, key: true },
  });
  if (!colorKeys.length || !products.length) return products;

  const [index, rows] = await Promise.all([
    loadIndex(client, tenantId),
    client.categoryAttributeValue.findMany({
      where: { attributeId: { in: colorKeys.map(({ id }) => id) }, color: { not: null } },
      select: { categoryId: true, attributeId: true, value: true, color: true },
    }),
  ]);
  const colorOf = new Map(
    rows.map((row) => [`${row.categoryId}:${row.attributeId}:${row.value}`, row.color])
  );

  return products.map((product) => ({
    ...product,
    variants: product.variants.map((variant) => {
      const colors = {};
      for (const { id, key } of colorKeys) {
        const value = variant.attributes?.[key];
        if (!value) continue;
        const ownerId = index.ownerOf(product.categoryId, key);
        const color = colorOf.get(`${ownerId}:${id}:${value}`) ?? knownColor(value);
        if (color) colors[key] = color;
      }
      return Object.keys(colors).length ? { ...variant, colors } : variant;
    }),
  }));
}
