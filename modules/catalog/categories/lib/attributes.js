import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";
import { withVariantColors } from "./attribute-colors.js";
import { getValueLists, registerValues, saveValueLists } from "./attribute-values.js";

const ATTRIBUTE_ORDER = { position: "asc" };

async function loadAttributeIndex(client, tenantId) {
  const [categories, catalog] = await Promise.all([
    client.categories.findMany({
      where: { tenantId },
      select: { id: true, parentId: true, attributes: { select: { attributeId: true } } },
    }),
    client.tenantAttribute.findMany({
      where: { tenantId },
      select: { id: true, key: true, label: true, type: true, position: true },
      orderBy: ATTRIBUTE_ORDER,
    }),
  ]);

  const byId = new Map(categories.map((category) => [category.id, category]));
  const keyById = new Map(catalog.map((attribute) => [attribute.id, attribute.key]));
  const attributeByKey = new Map(catalog.map((attribute) => [attribute.key, attribute]));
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

  // La categoría que define un atributo es la más alta de la cadena que lo tiene: las de
  // abajo lo heredan, y con él su lista de valores.
  const ownerOf = (categoryId, key, overrides) => {
    let owner = null;
    const seen = new Set();
    let current = categoryId ?? null;
    while (current !== null && !seen.has(current)) {
      seen.add(current);
      if (ownKeys(current, overrides).includes(key)) owner = current;
      current = byId.get(current)?.parentId ?? null;
    }
    return owner;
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

  return {
    keysFor,
    inheritedKeys,
    ownKeys,
    ownerOf,
    descendantsOf,
    sortKeys,
    order,
    attributeByKey,
  };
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

export async function getAttributeLabelsByCategory(client, tenantId, categoryIds) {
  const index = await loadAttributeIndex(client ?? prisma, tenantId);
  return new Map(
    categoryIds.map((id) => [
      id,
      index.sortKeys(index.keysFor(id)).map((key) => index.attributeByKey.get(key).label),
    ])
  );
}

export async function getCategoryAttributeValues(client, tenantId, categoryId) {
  const db = client ?? prisma;
  const index = await loadAttributeIndex(db, tenantId);
  return getValueLists(db, { tenantId, categoryId, index });
}

export async function registerVariantValues(client, { tenantId, categoryId, variants }) {
  const index = await loadAttributeIndex(client, tenantId);
  return registerValues(client, {
    index,
    entries: variants.map(({ attributes, colors }) => ({ categoryId, attributes, colors })),
  });
}

export function attachVariantColors(tenantId, products, client = prisma) {
  return withVariantColors(client, { tenantId, products, loadIndex: loadAttributeIndex });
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
        orderBy: { id: "asc" },
      },
    },
    orderBy: { id: "asc" },
  });

  const updates = [];
  const rows = [];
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
      rows.push({ categoryId, variant, attributes: next.attributes, next });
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

  const canonical = await registerValues(tx, {
    index,
    overrides,
    entries: rows,
    allowsMissingColor: true,
  });
  rows.forEach(({ variant, next }, position) => {
    const attributes = canonical[position];
    if (
      !sameJson(attributes, variant.attributes ?? {}) ||
      !sameJson(next.hiddenAttributes, variant.hiddenAttributes ?? {})
    ) {
      updates.push({ id: variant.id, attributes, hiddenAttributes: next.hiddenAttributes });
    }
  });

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

export async function setCategoryAttributes(
  tx,
  { tenantId, categoryId, attributeKeys, attributeValues, confirmHide }
) {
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

  const foreign = attributeValues?.find(({ key }) => !own.includes(key));
  if (foreign) {
    throw createError(
      `Los valores de "${foreign.key}" no se editan desde esta categoría`,
      "ATTRIBUTE_NOT_IN_CATEGORY",
      400,
      { validKeys: own }
    );
  }
  await saveValueLists(tx, { tenantId, categoryId, index, attributeValues });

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
