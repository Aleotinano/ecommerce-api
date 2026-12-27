import { createError } from "../../../../shared/utils/error.js";
import { normalizeHex } from "../../../../shared/domain/color-names.js";
import { findColor, missingColor, nameForHex, normalizeValue } from "./attribute-colors.js";

/**
 * La lista de cada atributo de una categoría: los valores guardados, en su orden, y
 * después los que alguna variante usa sin estar guardados (los que escribe un seed
 * directo en la base). `variants` cuenta también las pausadas: un valor que usa una
 * variante pausada no se puede quitar, porque volvería con ella.
 */
export async function getValueLists(client, { tenantId, categoryId, index }) {
  const categoryIds = index.descendantsOf(categoryId);
  const keys = [...index.keysFor(categoryId)];
  const stored = await client.categoryAttributeValue.findMany({
    where: {
      OR: keys.map((key) => ({
        categoryId: index.ownerOf(categoryId, key),
        attributeId: index.attributeByKey.get(key).id,
      })),
    },
    select: { attributeId: true, value: true, color: true },
    orderBy: [{ position: "asc" }, { id: "asc" }],
  });
  const used = await countUsedValues(client, tenantId, categoryIds);

  const lists = {};
  for (const key of keys) {
    const { id: attributeId, type } = index.attributeByKey.get(key);
    const counts = used.get(key) ?? new Map();
    const rows = stored.filter((row) => row.attributeId === attributeId);
    for (const value of counts.keys()) {
      if (!rows.some((row) => row.value === value)) rows.push({ value, color: normalizeHex(value) });
    }
    lists[key] = rows.map(({ value, color }) => ({
      value,
      ...(type === "COLOR" ? { color } : {}),
      variants: counts.get(value) ?? 0,
    }));
  }
  return lists;
}

async function countUsedValues(client, tenantId, categoryIds) {
  const rows = await client.$queryRaw`
    SELECT kv.key, kv.value, COUNT(*)::int AS variants
    FROM "ProductVariant" v
    JOIN "Product" p ON p.id = v."productId"
    CROSS JOIN LATERAL jsonb_each_text(v."attributes") AS kv(key, value)
    WHERE v."tenantId" = ${tenantId}
      AND p."categoryId" = ANY(${categoryIds}::int[])
    GROUP BY kv.key, kv.value
    ORDER BY kv.key, MIN(v.id)`;

  const used = new Map();
  for (const { key, value, variants } of rows) {
    if (!used.has(key)) used.set(key, new Map());
    used.get(key).set(value, variants);
  }
  return used;
}

/**
 * Suma a la lista los valores que todavía no están y devuelve los atributos con la
 * escritura de la lista: «ricota » pasa a ser «Ricota» si ya existe así.
 *
 * Un color nuevo necesita tono: `colors` lo trae por key. Sin él se busca uno conocido y,
 * si no hay, se rechaza, salvo con `allowsMissingColor` (mover un producto no puede fallar
 * por eso).
 */
export async function registerValues(
  client,
  { index, overrides, entries, allowsMissingColor = false }
) {
  const lists = new Map();

  const listFor = async (ownerId, key) => {
    const id = `${ownerId}:${key}`;
    if (!lists.has(id)) {
      const rows = await client.categoryAttributeValue.findMany({
        where: { categoryId: ownerId, attributeId: index.attributeByKey.get(key).id },
        select: { value: true, position: true, color: true },
        orderBy: { position: "asc" },
      });
      lists.set(id, { ownerId, key, rows, added: [] });
    }
    return lists.get(id);
  };

  const result = [];
  for (const { categoryId, attributes, colors } of entries) {
    const canonical = {};
    for (const [key, written] of Object.entries(attributes ?? {})) {
      const ownerId = index.ownerOf(categoryId, key, overrides);
      if (ownerId === null) {
        canonical[key] = written;
        continue;
      }
      const list = await listFor(ownerId, key);
      const attribute = index.attributeByKey.get(key);
      const isColor = attribute.type === "COLOR";
      const hex = isColor ? normalizeHex(written) : null;
      const value = hex ? nameForHex(hex, list.rows) : written;
      const found =
        list.rows.find((row) => row.value === value) ??
        list.rows.find((row) => normalizeValue(row.value) === normalizeValue(value));
      if (found) {
        canonical[key] = found.value;
        continue;
      }
      const color = isColor
        ? hex ?? colors?.[key] ?? (await findColor(client, { attributeId: attribute.id, value }))
        : null;
      if (isColor && !color && !allowsMissingColor) throw missingColor(value);
      const row = { value, color, position: (list.rows.at(-1)?.position ?? -1) + 1 };
      list.rows.push(row);
      list.added.push(row);
      canonical[key] = value;
    }
    result.push(canonical);
  }

  const data = [...lists.values()].flatMap(({ ownerId, key, added }) =>
    added.map((row) => ({
      ...row,
      categoryId: ownerId,
      attributeId: index.attributeByKey.get(key).id,
    }))
  );
  if (data.length) await client.categoryAttributeValue.createMany({ data, skipDuplicates: true });
  return result;
}

const label = (index, key) => index.attributeByKey.get(key).label;

function ensureNoDuplicates(index, key, values, previousValues) {
  const seen = new Map();
  for (const entry of values) {
    const normalized = normalizeValue(entry.value);
    const twin = seen.get(normalized);
    const untouched = (item) => item.from === item.value && previousValues.has(item.value);
    if (twin && !(twin.value !== entry.value && untouched(twin) && untouched(entry))) {
      throw createError(
        `"${entry.value}" está repetido en ${label(index, key)}`,
        "DUPLICATE_ATTRIBUTE_VALUE",
        400,
        { key, value: entry.value }
      );
    }
    seen.set(normalized, entry);
  }
}

/**
 * Reemplaza la lista propia de cada atributo. `from` es el nombre con que el cliente
 * conocía el valor: si cambió, se renombra también en las variantes y en las promos que
 * lo fijan. Un valor que falta en la lista nueva se quita, salvo que esté en uso.
 */
export async function saveValueLists(tx, { tenantId, categoryId, index, attributeValues }) {
  if (!attributeValues?.length) return;

  const categoryIds = index.descendantsOf(categoryId);
  const used = await countUsedValues(tx, tenantId, categoryIds);

  for (const { key, values } of attributeValues) {
    const attribute = index.attributeByKey.get(key);
    const stored = await tx.categoryAttributeValue.findMany({
      where: { categoryId, attributeId: attribute.id },
      select: { value: true, color: true },
    });
    const counts = used.get(key) ?? new Map();
    const previousValues = new Set([...stored.map((row) => row.value), ...counts.keys()]);

    ensureNoDuplicates(index, key, values, previousValues);

    const kept = new Set();
    const renames = {};
    for (const { value, from } of values) {
      if (from === undefined) continue;
      if (!previousValues.has(from) || kept.has(from)) {
        throw createError(
          `La lista de ${attribute.label} cambió mientras la editabas. Volvé a abrirla`,
          "ATTRIBUTE_VALUES_STALE",
          409,
          { key, value: from }
        );
      }
      kept.add(from);
      if (from !== value) renames[from] = value;
    }

    const inUse = [...counts].find(
      ([value]) => !kept.has(value) && !values.some((entry) => entry.value === value)
    );
    if (inUse) {
      throw createError(
        `"${inUse[0]}" lo usan variantes: cambialas antes de quitarlo`,
        "ATTRIBUTE_VALUE_IN_USE",
        409,
        { key, value: inUse[0], variants: inUse[1] }
      );
    }

    const colors = [];
    for (const { value, from, color } of values) {
      if (attribute.type !== "COLOR") continue;
      const saved = stored.find((row) => row.value === from)?.color;
      const next =
        color ?? saved ?? (await findColor(tx, { attributeId: attribute.id, value }));
      if (!next) throw missingColor(value);
      colors.push(next);
    }

    await tx.categoryAttributeValue.deleteMany({
      where: { categoryId, attributeId: attribute.id },
    });
    if (values.length) {
      await tx.categoryAttributeValue.createMany({
        data: values.map(({ value }, position) => ({
          categoryId,
          attributeId: attribute.id,
          value,
          color: colors[position] ?? null,
          position,
        })),
      });
    }
    if (Object.keys(renames).length) {
      await renameValues(tx, { tenantId, categoryIds, key, renames });
    }
  }
}

async function renameValues(tx, { tenantId, categoryIds, key, renames }) {
  const map = JSON.stringify(renames);
  await tx.$executeRaw`
    UPDATE "ProductVariant" v
    SET "attributes" = CASE
          WHEN ${map}::jsonb ? (v."attributes" ->> ${key}::text)
          THEN jsonb_set(v."attributes", ARRAY[${key}::text], ${map}::jsonb -> (v."attributes" ->> ${key}::text))
          ELSE v."attributes" END,
        "hiddenAttributes" = CASE
          WHEN ${map}::jsonb ? (v."hiddenAttributes" ->> ${key}::text)
          THEN jsonb_set(v."hiddenAttributes", ARRAY[${key}::text], ${map}::jsonb -> (v."hiddenAttributes" ->> ${key}::text))
          ELSE v."hiddenAttributes" END
    FROM "Product" p
    WHERE p.id = v."productId"
      AND v."tenantId" = ${tenantId}
      AND p."categoryId" = ANY(${categoryIds}::int[])
      AND (${map}::jsonb ? (v."attributes" ->> ${key}::text)
        OR ${map}::jsonb ? (v."hiddenAttributes" ->> ${key}::text))`;

  const rules = await tx.comboAllowedProduct.findMany({
    where: { tenantId, allowedProduct: { categoryId: { in: categoryIds } } },
    select: { id: true, allowedAttributes: true },
  });
  const rename = (value) => renames[value] ?? value;
  for (const rule of rules) {
    const fixed = rule.allowedAttributes?.[key];
    if (fixed === undefined) continue;
    const next = Array.isArray(fixed) ? fixed.map(rename) : rename(fixed);
    if (JSON.stringify(next) === JSON.stringify(fixed)) continue;
    await tx.comboAllowedProduct.update({
      where: { id: rule.id },
      data: { allowedAttributes: { ...rule.allowedAttributes, [key]: next } },
    });
  }
}
