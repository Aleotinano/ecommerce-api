import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";

export const ensureCategoryFitsProduct = async (tenantId, categoryId, productType) => {
  if (categoryId === undefined || categoryId === null) return;

  const category = await prisma.categories.findFirst({
    where: { id: categoryId, tenantId },
    select: { id: true, type: true },
  });

  if (!category) {
    throw createError("La categoría no existe", "CATEGORY_NOT_FOUND", 404);
  }

  if (category.type !== productType) {
    const error = createError(
      "La categoría no es del mismo tipo que el producto",
      "CATEGORY_TYPE_MISMATCH",
      400
    );
    error.details = { categoryType: category.type, productType };
    throw error;
  }
};
