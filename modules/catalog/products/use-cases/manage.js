import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";
import { deleteCloudinaryImage } from "../../../../shared/storage/images.js";
import { invalidateProductsCache } from "../lib/cache.js";
import { ensureCategoryFitsProduct } from "../lib/guards.js";
import { getByIdForManagement } from "./reads.js";
import { attachVariantColors, reconcileVariantAttributes } from "../../categories/lib/attributes.js";

export async function assignCategory({ tenantId, id, categoryId, confirmHide }) {
  const existing = await getByIdForManagement({ tenantId, id });
  await ensureCategoryFitsProduct(tenantId, categoryId, existing.type);

  const result = await prisma.$transaction(async (tx) => {
    await tx.product.update({ where: { id }, data: { categoryId } });
    await reconcileVariantAttributes(tx, { tenantId, productIds: [id], confirmHide });
    return tx.product.findFirst({
      where: { id, tenantId },
      include: {
        variants: {
          where: { isActive: true },
          orderBy: { id: "asc" },
        },
      },
    });
  });

  await invalidateProductsCache(tenantId);
  const [colored] = await attachVariantColors(tenantId, [result]);
  return colored;
}

export async function deleteProduct({ tenantId, id }) {
  await getByIdForManagement({ tenantId, id });

  const orderItemsCount = await prisma.orderItem.count({
    where: { productId: id },
  });
  if (orderItemsCount > 0) {
    throw createError(
      "No se puede eliminar un producto con pedidos asociados. Desactivalo en su lugar.",
      "PRODUCT_HAS_ORDERS",
      409
    );
  }

  // Los assets de Cloudinary de las sugerencias no viajan en la cascada de la
  // DB (ver ContentSuggestion/SuggestionImage en schema.prisma) — hay que
  // limpiarlos a mano, best-effort, antes de borrar el producto.
  const suggestionImages = await prisma.suggestionImage.findMany({
    where: { suggestion: { productId: id } },
    select: { imagePublicId: true },
  });
  await Promise.allSettled(
    suggestionImages.map((image) =>
      deleteCloudinaryImage(image.imagePublicId, { tenantId })
    )
  );

  const result = await prisma.product.delete({
    where: { id },
  });

  await invalidateProductsCache(tenantId);
  return result;
}
