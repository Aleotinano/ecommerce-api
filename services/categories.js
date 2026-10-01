import prisma from "../lib/prisma.js";
import { createError } from "../helpers/error.js";
import { wrap, delPattern, tenantNs } from "../lib/cache.js";

const CATEGORIES_TREE_TTL = 300;

function categoriesTreeKey(tenantId, type) {
  return `${tenantNs(tenantId)}:cat:tree:${type ?? "all"}`;
}

async function invalidateCategoriesCache(tenantId) {
  await delPattern(`${tenantNs(tenantId)}:cat:*`);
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
  async getAll({ tenantId, type, includeChildren = false } = {}) {
    return prisma.categories.findMany({
      where: { tenantId, ...(type && { type }) },
      orderBy: [{ position: "asc" }, { id: "asc" }],
      include: includeChildren
        ? { children: { orderBy: [{ position: "asc" }, { id: "asc" }] } }
        : undefined,
    });
  },

  async getById({ tenantId, id }) {
    const category = await prisma.categories.findFirst({
      where: { id, tenantId },
      include: {
        parent: true,
        children: { orderBy: [{ position: "asc" }, { id: "asc" }] },
      },
    });

    if (!category) {
      throw createError("La categoría no existe", "CATEGORY_NOT_FOUND", 404);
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

      return tx.categories.update({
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
          children: { orderBy: [{ position: "asc" }, { id: "asc" }] },
        },
      });
    });

    await invalidateCategoriesCache(tenantId);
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

  async getTree({ tenantId, type }) {
    return wrap(categoriesTreeKey(tenantId, type), CATEGORIES_TREE_TTL, async () => {
      const categories = await prisma.categories.findMany({
        where: { tenantId, ...(type && { type }) },
        orderBy: [{ position: "asc" }, { id: "asc" }],
        include: { parent: true },
      });

      return buildCategoryTree(categories);
    });
  },
};
