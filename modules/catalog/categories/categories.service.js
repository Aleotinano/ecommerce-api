import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { wrap, delPattern, tenantNs } from "../../../shared/infra/cache.js";
import { invalidateProductsCache } from "../products/products.service.js";
import {
  ensureTenantAttributes,
  invalidateAttributesCache,
  renameTenantAttributes,
  reorderTenantAttributes,
} from "../../tenants/tenant-attributes.service.js";
import {
  getAttributeLabelsByCategory,
  getCategoryAttributeValues,
  getCategoryAttributes,
  productIdsInCategories,
  reconcileVariantAttributes,
  setCategoryAttributes,
} from "./lib/attributes.js";

const CATEGORIES_TREE_TTL = 300;

const CATEGORY_ORDER = [{ position: "asc" }, { id: "asc" }];

function categoriesTreeKey(tenantId, type, onlyActive) {
  return `${tenantNs(tenantId)}:cat:tree:${type ?? "all"}:${onlyActive ? "active" : "any"}`;
}

/**
 * La tienda solo ve una categoría si está activa y toda su cadena de padres
 * también: una subcategoría activa de una desactivada no tiene dónde colgarse.
 * El catálogo de categorías de un tenant es chico, así que se resuelve en memoria.
 */
function storefrontVisibility(categories) {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const memo = new Map();

  const isVisible = (category) => {
    if (memo.has(category.id)) return memo.get(category.id);
    // Marca provisoria: corta un ciclo si la base lo tuviera.
    memo.set(category.id, false);
    const parent = category.parentId === null ? null : byId.get(category.parentId);
    const visible =
      category.isActive && (category.parentId === null || (!!parent && isVisible(parent)));
    memo.set(category.id, visible);
    return visible;
  };

  return isVisible;
}

/**
 * Categorías que la tienda no muestra. Sus productos tampoco se venden: apagar
 * «Desayunos» a la noche es sacar los desayunos de la carta, no solo el título.
 */
export async function hiddenCategoryIds(tenantId, client = prisma) {
  const categories = await client.categories.findMany({
    where: { tenantId },
    select: { id: true, parentId: true, isActive: true },
  });
  const isVisible = storefrontVisibility(categories);
  return categories.filter((category) => !isVisible(category)).map((c) => c.id);
}

export function isInHiddenCategory(product, hiddenIds) {
  return product.categoryId !== null && hiddenIds.includes(product.categoryId);
}

async function visibleCategories(tenantId, type) {
  const categories = await prisma.categories.findMany({
    where: { tenantId, ...(type && { type }) },
    orderBy: CATEGORY_ORDER,
  });
  return categories.filter(storefrontVisibility(categories));
}

// También el de productos: qué productos ve la tienda depende de qué categorías
// están activas.
async function invalidateCategoriesCache(tenantId) {
  await Promise.all([
    delPattern(`${tenantNs(tenantId)}:cat:*`),
    invalidateProductsCache(tenantId),
  ]);
}

async function ensureParentExists(tx, tenantId, parentId) {
  if (parentId === undefined || parentId === null) return null;

  const parent = await tx.categories.findFirst({
    where: { id: parentId, tenantId },
    select: { id: true, parentId: true, type: true },
  });

  if (!parent) {
    throw createError(
      "La categoría padre no existe",
      "PARENT_CATEGORY_NOT_FOUND",
      404
    );
  }

  return parent;
}

async function ensureNoCircularHierarchy(tx, tenantId, categoryId, parentId) {
  if (parentId === undefined || parentId === null) return;

  if (categoryId === parentId) {
    throw createError(
      "Una categoría no puede ser su propia padre",
      "INVALID_PARENT_CATEGORY",
      400
    );
  }

  let currentParentId = parentId;

  while (currentParentId !== null) {
    if (currentParentId === categoryId) {
      throw createError(
        "No se puede crear una jerarquía circular entre categorías",
        "CATEGORY_CIRCULAR_HIERARCHY",
        400
      );
    }

    const current = await tx.categories.findFirst({
      where: { id: currentParentId, tenantId },
      select: { parentId: true },
    });

    if (!current) {
      throw createError(
        "La categoría padre no existe",
        "PARENT_CATEGORY_NOT_FOUND",
        404
      );
    }

    currentParentId = current.parentId;
  }
}

function ensureSameTypeAsParent(parent, type) {
  if (parent && parent.type !== type) {
    throw createError(
      "Una subcategoría tiene que ser del mismo tipo que su categoría padre",
      "CATEGORY_TYPE_MISMATCH",
      400
    );
  }
}

// Cambiar el tipo de una categoría que ya se usa dejaría productos, subcategorías o
// reglas de combo apuntando a una categoría del tipo equivocado: se pide vaciarla antes.
async function ensureTypeChangeAllowed(tx, tenantId, id, type) {
  const [products, children, comboRules] = await Promise.all([
    tx.product.count({ where: { tenantId, categoryId: id, type: { not: type } } }),
    tx.categories.count({ where: { tenantId, parentId: id, type: { not: type } } }),
    type === "PRODUCTO"
      ? 0
      : tx.comboAllowedCategory.count({ where: { tenantId, categoryId: id } }),
  ]);

  if (products > 0 || children > 0 || comboRules > 0) {
    const error = createError(
      "No se puede cambiar el tipo: la categoría tiene productos, subcategorías o combos de otro tipo",
      "CATEGORY_TYPE_IN_USE",
      409
    );
    error.details = { products, children, comboRules };
    throw error;
  }
}

function buildCategoryTree(categories, parentId = null) {
  return categories
    .filter((c) => c.parentId === parentId)
    .map((c) => ({
      ...c,
      children: buildCategoryTree(categories, c.id),
    }));
}

export const CategoryModel = {
  async getAll({ tenantId, type, includeChildren = false, onlyActive = false } = {}) {
    if (onlyActive) {
      const visibles = await visibleCategories(tenantId, type);
      if (!includeChildren) return visibles;
      return visibles.map((category) => ({
        ...category,
        children: visibles.filter((child) => child.parentId === category.id),
      }));
    }

    return prisma.categories.findMany({
      where: { tenantId, ...(type && { type }) },
      orderBy: CATEGORY_ORDER,
      include: includeChildren
        ? { children: { orderBy: CATEGORY_ORDER } }
        : undefined,
    });
  },

  async getById({ tenantId, id, onlyActive = false }) {
    const category = await prisma.categories.findFirst({
      where: { id, tenantId },
      include: {
        parent: true,
        children: { orderBy: CATEGORY_ORDER },
      },
    });

    if (!category) {
      throw createError("La categoría no existe", "CATEGORY_NOT_FOUND", 404);
    }

    Object.assign(category, await getCategoryAttributes(prisma, tenantId, id));
    if (!onlyActive) {
      category.attributeValues = await getCategoryAttributeValues(prisma, tenantId, id);
    }

    if (onlyActive) {
      const visibles = await visibleCategories(tenantId);
      const visibleIds = new Set(visibles.map((c) => c.id));
      if (!visibleIds.has(category.id)) {
        throw createError("La categoría no existe", "CATEGORY_NOT_FOUND", 404);
      }
      category.children = category.children.filter((child) => visibleIds.has(child.id));
    }

    return category;
  },

  async getByIdForManagement({ tenantId, id }) {
    const category = await prisma.categories.findFirst({
      where: { id, tenantId },
    });

    if (!category) {
      throw createError("La categoría no existe", "CATEGORY_NOT_FOUND", 404);
    }

    return category;
  },

  async create({
    tenantId,
    name,
    description,
    isActive,
    icon,
    imageUrl,
    imgPublicId,
    parentId,
    position,
    type,
  }) {
    const result = await prisma.$transaction(async (tx) => {
      const exists = await tx.categories.findFirst({
        where: { tenantId, name },
      });

      if (exists) {
        throw createError(
          "Ya existe una categoría con ese nombre",
          "CATEGORY_ALREADY_EXISTS",
          409
        );
      }

      const parent = await ensureParentExists(tx, tenantId, parentId);
      // Sin tipo explícito, una subcategoría hereda el del padre.
      const effectiveType = type ?? parent?.type ?? "PRODUCTO";
      ensureSameTypeAsParent(parent, effectiveType);

      return tx.categories.create({
        data: {
          tenantId,
          name,
          description: description ?? null,
          isActive: isActive ?? true,
          icon: icon ?? null,
          imageUrl: imageUrl ?? null,
          imgPublicId: imgPublicId ?? null,
          parentId: parentId ?? null,
          position: position ?? 0,
          type: effectiveType,
        },
      });
    });

    await invalidateCategoriesCache(tenantId);
    return result;
  },

  async edit({
    tenantId,
    id,
    name,
    description,
    isActive,
    icon,
    imageUrl,
    imgPublicId,
    parentId,
    position,
    type,
  }) {
    const result = await prisma.$transaction(async (tx) => {
      const category = await tx.categories.findFirst({
        where: { id, tenantId },
      });

      if (!category) {
        throw createError("La categoría no existe", "CATEGORY_NOT_FOUND", 404);
      }

      if (name !== undefined) {
        const conflict = await tx.categories.findFirst({
          where: { tenantId, name, NOT: { id } },
        });

        if (conflict) {
          throw createError(
            "Ya existe otra categoría con ese nombre",
            "CATEGORY_ALREADY_EXISTS",
            409
          );
        }
      }

      const targetType = type ?? category.type;

      if (parentId !== undefined || targetType !== category.type) {
        const targetParentId = parentId !== undefined ? parentId : category.parentId;
        const parent = await ensureParentExists(tx, tenantId, targetParentId);
        ensureSameTypeAsParent(parent, targetType);
      }

      if (parentId !== undefined) {
        await ensureNoCircularHierarchy(tx, tenantId, id, parentId);
      }

      if (targetType !== category.type) {
        await ensureTypeChangeAllowed(tx, tenantId, id, targetType);
      }

      const updated = await tx.categories.update({
        where: { id },
        data: {
          ...(name !== undefined && { name }),
          ...(description !== undefined && { description }),
          ...(isActive !== undefined && { isActive }),
          ...(icon !== undefined && { icon }),
          ...(imageUrl !== undefined && { imageUrl }),
          ...(imgPublicId !== undefined && { imgPublicId }),
          ...(parentId !== undefined && { parentId }),
          ...(position !== undefined && { position }),
          ...(type !== undefined && { type }),
        },
        include: {
          parent: true,
          children: { orderBy: CATEGORY_ORDER },
        },
      });

      if (parentId !== undefined && parentId !== category.parentId) {
        const descendants = await tx.categories.findMany({
          where: { tenantId },
          select: { id: true, parentId: true },
        });
        const ids = [id];
        for (let i = 0; i < ids.length; i++) {
          for (const row of descendants) if (row.parentId === ids[i]) ids.push(row.id);
        }
        await reconcileVariantAttributes(tx, {
          tenantId,
          productIds: await productIdsInCategories(tx, tenantId, ids),
          confirmHide: true,
        });
      }

      return Object.assign(updated, await getCategoryAttributes(tx, tenantId, id));
    });

    await invalidateCategoriesCache(tenantId);
    return result;
  },

  async setAttributes({
    tenantId,
    id,
    attributeKeys,
    newAttributes,
    labels,
    attributeOrder,
    attributeValues,
    confirmHide,
  }) {
    const result = await prisma.$transaction(async (tx) => {
      const category = await tx.categories.findFirst({ where: { id, tenantId } });
      if (!category) {
        throw createError("La categoría no existe", "CATEGORY_NOT_FOUND", 404);
      }
      await renameTenantAttributes(tx, { tenantId, labels });
      await reorderTenantAttributes(tx, { tenantId, attributeOrder });
      const createdKeys = await ensureTenantAttributes(tx, { tenantId, newAttributes });
      const newValues = createdKeys.flatMap((key, position) => {
        const { values } = newAttributes[position];
        return values?.length ? [{ key, values }] : [];
      });
      await setCategoryAttributes(tx, {
        tenantId,
        categoryId: id,
        attributeKeys: [...new Set([...attributeKeys, ...createdKeys])],
        attributeValues: [...(attributeValues ?? []), ...newValues],
        confirmHide,
      });
      return getCategoryAttributes(tx, tenantId, id);
    });

    await Promise.all([invalidateCategoriesCache(tenantId), invalidateAttributesCache(tenantId)]);
    return result;
  },

  async delete({ tenantId, id }) {
    const result = await prisma.$transaction(async (tx) => {
      const category = await tx.categories.findFirst({
        where: { id, tenantId },
        include: {
          products: { select: { id: true } },
          children: { select: { id: true } },
        },
      });

      if (!category) {
        throw createError("La categoría no existe", "CATEGORY_NOT_FOUND", 404);
      }

      if (category.products.length > 0) {
        throw createError(
          "No se puede eliminar: la categoría tiene productos asociados",
          "CATEGORY_HAS_PRODUCTS",
          409
        );
      }

      if (category.children.length > 0) {
        throw createError(
          "No se puede eliminar: la categoría tiene subcategorías",
          "CATEGORY_HAS_CHILDREN",
          409
        );
      }

      return tx.categories.delete({ where: { id } });
    });

    await invalidateCategoriesCache(tenantId);
    return result;
  },

  async getTree({ tenantId, type, onlyActive = false }) {
    return wrap(categoriesTreeKey(tenantId, type, onlyActive), CATEGORIES_TREE_TTL, async () => {
      const categories = onlyActive
        ? await visibleCategories(tenantId, type)
        : await prisma.categories.findMany({
            where: { tenantId, ...(type && { type }) },
            orderBy: CATEGORY_ORDER,
          });

      return buildCategoryTree(categories);
    });
  },

  // La cantidad y los atributos van fuera del cache del árbol: cambian al guardar un
  // producto o el catálogo de atributos, que no lo invalidan.
  async getTreeWithSummary({ tenantId, type }) {
    const tree = await this.getTree({ tenantId, type });
    const flatten = (items) => items.flatMap((item) => [item.id, ...flatten(item.children)]);

    const [counts, labels] = await Promise.all([
      prisma.product.groupBy({
        by: ["categoryId"],
        where: { tenantId, categoryId: { not: null } },
        _count: { _all: true },
      }),
      getAttributeLabelsByCategory(prisma, tenantId, flatten(tree)),
    ]);
    const countById = new Map(counts.map((row) => [row.categoryId, row._count._all]));

    const addSummary = (items) =>
      items.map((item) => ({
        ...item,
        productCount: countById.get(item.id) ?? 0,
        attributeLabels: labels.get(item.id) ?? [],
        children: addSummary(item.children),
      }));
    return addSummary(tree);
  },
};
