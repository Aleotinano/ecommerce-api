import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";
import { wrap, tenantNs } from "../../../../shared/infra/cache.js";
import { PRODUCT_DETAIL_TTL } from "../lib/cache.js";
import { attachVariantColors } from "../../categories/lib/attributes.js";
import { fixedAttributesData, matchesFixedAttributes } from "../lib/combo-rules.js";

export async function getComboOptions({ tenantId, id, includeInactive = false }) {
  const key = `${tenantNs(tenantId)}:prod:combo:${id}${includeInactive ? ":admin" : ""}`;

  return wrap(key, PRODUCT_DETAIL_TTL, async () => {
    const product = await prisma.product.findFirst({
      where: { id, tenantId },
      select: { id: true, type: true, comboMinItems: true, comboMaxItems: true },
    });

    if (!product) {
      throw createError("Producto no encontrado", "PRODUCT_NOT_FOUND", 404);
    }
    if (product.type !== "COMBO") {
      throw createError("El producto no es un combo", "PRODUCT_NOT_COMBO", 400);
    }

    const [rules, categoryOptions] = await Promise.all([
      prisma.comboAllowedProduct.findMany({
        where: { comboProductId: id, tenantId, isActive: true },
        include: {
          allowedProduct: {
            include: {
              variants: { where: { isActive: true }, orderBy: { id: "asc" } },
            },
          },
        },
      }),
      prisma.comboAllowedCategory.findMany({
        where: { comboProductId: id, tenantId, isActive: true },
        include: { category: { select: { id: true, name: true } } },
      }),
    ]);

    const allowed = await attachVariantColors(
      tenantId,
      rules.map((rule) => rule.allowedProduct)
    );
    const options = rules.map((rule, position) => ({
      ...rule,
      allowedProduct: allowed[position],
    }));

    // `allowedVariantId` no-null = la regla fija una presentación puntual. Se recorta
    // `variants[]` a esa: el panel del combo no tiene que ofrecer lo que
    // `validateComboSelection` va a rechazar con COMBO_VARIANT_NOT_ALLOWED. Se
    // devuelve además el id para que el front sepa que no hay nada que elegir y no
    // pinte un selector de una sola opción.
    const toAllowedProduct = (
      product,
      minQty,
      maxQty,
      allowedVariantId = null,
      allowedAttributes = null
    ) => ({
      productId: product.id,
      name: product.name,
      img: product.img,
      isActive: product.isActive,
      type: product.type,
      // El combo es siempre UNIT, pero sus COMPONENTES no: el panel los lista con
      // precio, y "18000" no dice lo mismo si ese componente se vende por kilo.
      saleUnit: product.saleUnit,
      saleUnitLabel: product.saleUnitLabel,
      saleUnitStep: product.saleUnitStep,
      minQty,
      maxQty,
      allowedVariantId,
      allowedAttributes: fixedAttributesData(allowedAttributes) ?? null,
      variants: product.variants
        .filter((variant) => allowedVariantId == null || variant.id === allowedVariantId)
        .filter((variant) => matchesFixedAttributes(variant, fixedAttributesData(allowedAttributes)))
        .map((variant) => ({
          id: variant.id,
          attributes: variant.attributes,
          ...(variant.colors ? { colors: variant.colors } : {}),
          price: variant.price,
          stock: variant.stock,
        })),
    });

    // Las filas de comboAllowedProduct tienen dos sabores (ver schema.prisma):
    // standalone (FK null, whitelist legacy per-producto) van a `allowedProducts`;
    // las ligadas a una regla de categoría son sus MIEMBROS explícitos.
    const standaloneOptions = options.filter((option) => option.comboAllowedCategoryId == null);
    const membersByRuleId = new Map();
    for (const option of options) {
      if (option.comboAllowedCategoryId == null) continue;
      const list = membersByRuleId.get(option.comboAllowedCategoryId) ?? [];
      list.push(option);
      membersByRuleId.set(option.comboAllowedCategoryId, list);
    }

    const standaloneProductIds = new Set(
      standaloneOptions.map((option) => option.allowedProductId)
    );

    // Cada regla de categoría expande a sus miembros explícitos si los tiene; si
    // no, a TODOS sus productos activos (siempre PRODUCTO, nunca COMBO ni el propio
    // combo), salteando los standalone (esos ya aparecen en `allowedProducts` con
    // su propia regla, más específica — ver modules/catalog/combos/combos.service.js). minQty/maxQty son
    // el TOTAL DEL GRUPO: la suma elegida de la categoría debe caer en ese rango.
    const allowedCategories = await Promise.all(
      categoryOptions
        .filter((option) => option.category != null)
        .map(async (option) => {
          const members = membersByRuleId.get(option.id) ?? [];
          const memberProducts = members
            .filter((member) => member.allowedProduct.isActive)
            .map((member) => member.allowedProduct);
          // Solo los miembros explícitos pueden fijar variante (una regla sin
          // miembros abarca la categoría entera, productos futuros incluidos).
          const pinnedByProductId = new Map(
            members.map((member) => [member.allowedProductId, member.allowedVariantId ?? null])
          );

          const categoryProducts = members.length
            ? memberProducts
            : await attachVariantColors(
                tenantId,
                await prisma.product.findMany({
                  where: {
                    tenantId,
                    categoryId: option.categoryId,
                    isActive: true,
                    type: "PRODUCTO",
                    id: { notIn: [id, ...standaloneProductIds] },
                  },
                  include: { variants: { where: { isActive: true }, orderBy: { id: "asc" } } },
                })
              );

          return {
            categoryId: option.categoryId,
            categoryName: option.category.name,
            minQty: option.minQty,
            maxQty: option.maxQty,
            // Vacío = sin miembros explícitos (toda la categoría, incluye productos
            // futuros). El admin lo usa para precargar el picker.
            memberProductIds: members.map((member) => member.allowedProductId),
            products: categoryProducts.map((product) =>
              toAllowedProduct(
                product,
                option.minQty,
                option.maxQty,
                pinnedByProductId.get(product.id) ?? null
              )
            ),
          };
        })
    );

    const allowedProducts = standaloneOptions.map((option) =>
      toAllowedProduct(
        option.allowedProduct,
        option.minQty,
        option.maxQty,
        option.allowedVariantId ?? null,
        option.allowedAttributes ?? null
      )
    );
    const isAvailable =
      allowedProducts.every(
        (allowed) => !allowed.minQty || (allowed.isActive && allowed.variants.length > 0)
      ) &&
      allowedCategories.every(
        (category) =>
          !category.minQty || category.products.some((allowed) => allowed.variants.length > 0)
      );

    return {
      comboMinItems: product.comboMinItems,
      comboMaxItems: product.comboMaxItems,
      isAvailable,
      allowedProducts: allowedProducts.filter(
        (allowed) => includeInactive || allowed.isActive
      ),
      allowedCategories,
    };
  });
}
