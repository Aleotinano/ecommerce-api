import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";

const ATTRIBUTE_ORDER = { position: "asc" };

async function loadAttributeIndex(client, tenantId) {
  const [categories, catalog] = await Promise.all([
    client.categories.findMany({
      where: { tenantId },
      select: { id: true, parentId: true, attributes: { select: { attributeId: true } } },
    }),
    client.tenantAttribute.findMany({
      where: { tenantId },
      select: { id: true, key: true, position: true },
      orderBy: ATTRIBUTE_ORDER,
    }),
  ]);

  const byId = new Map(categories.map((category) => [category.id, category]));
  const keyById = new Map(catalog.map((attribute) => [attribute.id, attribute.key]));
  const order = catalog.map((attribute) => attribute.key);

  const ownKeys = (categoryId, overrides) => {
    if (overrides?.has(categoryId)) return overrides.get(categoryId);
    const category = byId.get(categoryId);
    return (category?.attributes ?? [])
      .map((row) => keyById.get(row.attributeId))
      .filter(Boolean);
  };

  const inheritedKeys = (categoryId, overrides) => {
    const keys = new Set();
    const seen = new Set();
    let current = byId.get(categoryId)?.parentId ?? null;
    while (current !== null && !seen.has(current)) {
      seen.add(current);
      for (const key of ownKeys(current, overrides)) keys.add(key);
      current = byId.get(current)?.parentId ?? null;
    }
    return keys;
  };

  const keysFor = (categoryId, overrides) => {
    if (categoryId === null || categoryId === undefined) return new Set();
    const keys = inheritedKeys(categoryId, overrides);
    for (const key of ownKeys(categoryId, overrides)) keys.add(key);
    return keys;
  };

  const descendantsOf = (categoryId) => {
    const result = [categoryId];
    for (let i = 0; i < result.length; i++) {
      for (const category of categories) {
        if (category.parentId === result[i]) result.push(category.id);
      }
    }
    return result;
  };

  const sortKeys = (keys) => order.filter((key) => keys.has(key));

  return { keysFor, inheritedKeys, ownKeys, descendantsOf, sortKeys, order };
}

export async function getAttributeKeysForCategory(client, tenantId, categoryId) {
  const index = await loadAttributeIndex(client ?? prisma, tenantId);
  return index.sortKeys(index.keysFor(categoryId));
}

export async function getCategoryAttributes(client, tenantId, categoryId) {
  const index = await loadAttributeIndex(client ?? prisma, tenantId);
  const inherited = index.inheritedKeys(categoryId);
  const own = new Set(index.ownKeys(categoryId).filter((key) => !inherited.has(key)));
  return { attributeKeys: index.sortKeys(own), inheritedAttributeKeys: index.sortKeys(inherited) };
}

const MAX_VALUES_PER_ATTRIBUTE = 8;

export async function getCategoryAttributeValues(client, tenantId, categoryId) {
  const db = client ?? prisma;
  const index = await loadAttributeIndex(db, tenantId);
  const categoryIds = index.descendantsOf(categoryId);
  const rows = await db.$queryRaw`
    SELECT kv.key, kv.value
    FROM "ProductVariant" v
    JOIN "Product" p ON p.id = v."productId"
    CROSS JOIN LATERAL jsonb_each_text(v."attributes") AS kv(key, value)
    WHERE v."tenantId" = ${tenantId}
      AND v."isActive" = true
      AND p."categoryId" = ANY(${categoryIds}::int[])
    GROUP BY kv.key, kv.value
    ORDER BY kv.key, MIN(v.id)`;

  const values = {};
  for (const { key, value } of rows) {
    values[key] ??= [];
    if (values[key].length < MAX_VALUES_PER_ATTRIBUTE) values[key].push(value);
  }
  return values;
}

function splitVariant(variant, allowed, order) {
  const all = { ...(variant.hiddenAttributes ?? {}), ...(variant.attributes ?? {}) };
  const attributes = {};
  const hiddenAttributes = {};
  for (const key of order) {
    if (all[key] === undefined) continue;
    if (allowed.has(key)) attributes[key] = all[key];
  }
  for (const [key, value] of Object.entries(all)) {
    if (!allowed.has(key)) hiddenAttributes[key] = value;
  }
  const hides = Object.keys(variant.attributes ?? {}).some((key) => !allowed.has(key));
  return { attributes, hiddenAttributes, hides };
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function reconcileVariantAttributes(
  tx,
  { tenantId, productIds, categoryFor, overrides, confirmHide, dryRun }
) {
  if (!productIds.length) return;

  const index = await loadAttributeIndex(tx, tenantId);
  const products = await tx.product.findMany({
    where: { tenantId, id: { in: productIds } },
    select: {
      id: true,
      categoryId: true,
      variants: {
        select: { id: true, attributes: true, hiddenAttributes: true, isActive: true },
      },
    },
  });

  const updates = [];
  const hiddenProducts = new Set();
  let hiddenVariants = 0;
  let collisions = 0;

  for (const product of products) {
    const categoryId = categoryFor ? categoryFor(product) : product.categoryId;
    const allowed = index.keysFor(categoryId, overrides);
    const seen = new Set();
    let collides = false;

    for (const variant of product.variants) {
      const next = splitVariant(variant, allowed, index.order);
      if (next.hides) {
        hiddenVariants += 1;
        hiddenProducts.add(product.id);
      }
      if (variant.isActive) {
        const signature = JSON.stringify(next.attributes);
        if (seen.has(signature)) collides = true;
        seen.add(signature);
      }
      if (
        !sameJson(next.attributes, variant.attributes ?? {}) ||
        !sameJson(next.hiddenAttributes, variant.hiddenAttributes ?? {})
      ) {
        updates.push({ id: variant.id, ...next });
      }
    }
    if (collides && hiddenProducts.has(product.id)) collisions += 1;
  }

  if (hiddenVariants > 0 && !confirmHide) {
    const error = createError(
      "Hay variantes con valores que se van a dejar de mostrar",
      "ATTRIBUTE_VALUES_WILL_HIDE",
      409
    );
    error.details = { variants: hiddenVariants, products: hiddenProducts.size, collisions };
    throw error;
  }
  if (dryRun) return;

  for (const update of updates) {
    await tx.productVariant.update({
      where: { id: update.id },
      data: { attributes: update.attributes, hiddenAttributes: update.hiddenAttributes },
    });
  }
}

export async function productIdsInCategories(tx, tenantId, categoryIds) {
  const products = await tx.product.findMany({
    where: { tenantId, categoryId: { in: categoryIds } },
    select: { id: true },
  });
  return products.map((product) => product.id);
}

export async function setCategoryAttributes(tx, { tenantId, categoryId, attributeKeys, confirmHide }) {
  const index = await loadAttributeIndex(tx, tenantId);
  const catalog = await tx.tenantAttribute.findMany({
    where: { tenantId },
    select: { id: true, key: true },
  });
  const idByKey = new Map(catalog.map((attribute) => [attribute.key, attribute.id]));

  const unknown = attributeKeys.filter((key) => !idByKey.has(key));
  if (unknown.length) {
    throw createError(
      `El atributo "${unknown[0]}" no está definido para esta tienda`,
      "UNKNOWN_ATTRIBUTE",
      400,
      { validKeys: catalog.map((attribute) => attribute.key) }
    );
  }

  const inherited = index.inheritedKeys(categoryId);
  const own = [...new Set(attributeKeys)].filter((key) => !inherited.has(key));

  const productIds = await productIdsInCategories(tx, tenantId, index.descendantsOf(categoryId));
  await reconcileVariantAttributes(tx, {
    tenantId,
    productIds,
    overrides: new Map([[categoryId, own]]),
    confirmHide,
  });

  await tx.categoryAttribute.deleteMany({ where: { categoryId } });
  if (own.length) {
    await tx.categoryAttribute.createMany({
      data: own.map((key) => ({ categoryId, attributeId: idByKey.get(key) })),
    });
  }
}
