import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";
import { DEFAULT_SALE_UNIT } from "../../../../shared/domain/sale-unit.js";
import { usesVariants } from "../../../../shared/domain/service-booking.js";
import { invalidateProductsCache } from "../lib/cache.js";
import { ensureCategoryFitsProduct } from "../lib/guards.js";
import {
  ensureComboOptionsValid,
  ensureComboCategoryOptionsValid,
  buildComboMemberRows,
  deriveComboRange,
  isFixedComboOptions,
  fixedAttributesData,
} from "../lib/combo-rules.js";
import { buildVariantsWithSku, toVariantCreateData } from "../lib/variant-data.js";
import { attachVariantColors, getAttributeKeysForCategory } from "../../categories/lib/attributes.js";

export async function create({
  tenantId,
  name,
  description,
  categoryId,
  price,
  stock,
  saleUnit,
  img,
  imgPublicId,
  isActive,
  type,
  variants = [],
  comboMinItems,
  comboMaxItems,
  comboOptions = [],
  comboCategoryOptions = [],
  serviceRecipient,
  serviceRecipientLabel,
  prepTimeValue,
  prepTimeUnit,
}) {
  await ensureCategoryFitsProduct(tenantId, categoryId, type);

  let variantsWithSku = [];

  if (usesVariants(type)) {
    // `variants` puede venir vacío: alta en 2 pasos (el admin agrega la variante
    // principal después vía /variants/:productId), o traer `price`/`stock` sueltos
    // como atajo de alta en 1 paso (mutuamente excluyente con `variants[]`, ya
    // validado en el schema). Si vienen, la primera queda marcada `isDefault`.
    //
    // SERVICIO: mismo camino, sin stock — sus variantes lo guardan en 0 (la columna
    // es NOT NULL) y nadie lo lee, ver `resolveProductStock`.
    const effectiveVariants = (
      variants.length > 0 ? variants : price !== undefined ? [{ price, stock }] : []
    ).map((variant) => (type === "SERVICIO" ? { ...variant, stock: 0 } : variant));
    if (effectiveVariants.length > 0) {
      variantsWithSku = await buildVariantsWithSku({
        tenantId,
        productName: name,
        variants: effectiveVariants,
        categoryId: categoryId ?? null,
        allowedKeys: await getAttributeKeysForCategory(prisma, tenantId, categoryId ?? null),
      });
    }
  } else if (type === "COMBO") {
    if (variants.length > 0) {
      throw createError("Un combo no admite variantes", "VARIANTS_NOT_ALLOWED", 400);
    }
    if (price === undefined) {
      throw createError(
        "El precio es requerido para un combo",
        "PRICE_REQUIRED",
        400
      );
    }
    if (comboCategoryOptions.length > 0 || isFixedComboOptions(comboOptions)) {
      // El rango total se deriva de la suma de las reglas; si el cliente mandó
      // min/max explícitos se ignoran (fuente única: las reglas).
      ({ comboMinItems, comboMaxItems } = deriveComboRange(comboCategoryOptions, comboOptions));
    } else if (comboMinItems == null || comboMaxItems == null) {
      // Camino legacy: whitelist solo por producto suelto exige rango explícito.
      throw createError(
        "comboMinItems y comboMaxItems son requeridos para un combo",
        "COMBO_RANGE_REQUIRED",
        400
      );
    }
    await ensureComboOptionsValid(tenantId, comboOptions);
    await ensureComboCategoryOptionsValid(tenantId, comboCategoryOptions);
  }

  const data = {
    tenantId,
    name,
    description: description ?? null,
    categoryId: categoryId ?? null,
    // Exclusivo de COMBO — para PRODUCTO el precio vive en cada variante.
    price: type === "COMBO" ? price : null,
    img: img ?? null,
    imgPublicId: imgPublicId ?? null,
    isActive: isActive ?? true,
    type,
    // Un combo se vende de a uno: su precio es fijo POR COMBO, no por kilo de combo.
    // El Zod ya rechaza mandarlo; esto es el piso y el CHECK de la base es la red. Un
    // servicio tampoco: lo que se vende es un turno.
    saleUnit: type === "PRODUCTO" ? saleUnit ?? DEFAULT_SALE_UNIT : DEFAULT_SALE_UNIT,
    isCombo: type === "COMBO",
    comboMinItems: type === "COMBO" ? comboMinItems ?? null : null,
    comboMaxItems: type === "COMBO" ? comboMaxItems ?? null : null,
    // Exclusivos de SERVICIO. Sin `serviceRecipient` explícito el servicio es
    // DIRECTO: no le pide al cliente nada que el local no haya decidido pedir.
    serviceRecipient: type === "SERVICIO" ? serviceRecipient ?? "DIRECTO" : null,
    serviceRecipientLabel: type === "SERVICIO" ? serviceRecipientLabel ?? null : null,
    prepTimeValue: prepTimeValue ?? null,
    prepTimeUnit: prepTimeUnit ?? null,
  };

  // Transacción porque los miembros explícitos de cada regla de categoría
  // necesitan el `id` de su ComboAllowedCategory recién creada (no se pueden
  // anidar en el mismo `create`).
  const result = await prisma.$transaction(async (tx) => {
    const created = await tx.product.create({
      data: {
        ...data,
        variants:
          variantsWithSku.length > 0
            ? {
                create: variantsWithSku.map((variant, index) =>
                  toVariantCreateData(tenantId, variant, index === 0)
                ),
              }
            : undefined,
        comboOptions:
          type === "COMBO" && comboOptions.length
            ? {
                create: comboOptions.map((option) => ({
                  tenantId,
                  allowedProductId: option.allowedProductId,
                  allowedVariantId: option.allowedVariantId ?? null,
                  allowedAttributes: fixedAttributesData(option.allowedAttributes),
                  minQty: option.minQty ?? 0,
                  maxQty: option.maxQty ?? null,
                })),
              }
            : undefined,
        comboCategoryOptions:
          type === "COMBO" && comboCategoryOptions.length
            ? {
                create: comboCategoryOptions.map((option) => ({
                  tenantId,
                  categoryId: option.categoryId,
                  minQty: option.minQty ?? 0,
                  maxQty: option.maxQty ?? null,
                })),
              }
            : undefined,
      },
      include: {
        variants: {
          orderBy: { id: "asc" },
        },
        comboOptions: true,
        comboCategoryOptions: true,
      },
    });

    const memberRows = buildComboMemberRows({
      tenantId,
      comboProductId: created.id,
      comboCategoryOptions,
      createdRules: created.comboCategoryOptions,
    });
    if (memberRows.length) {
      await tx.comboAllowedProduct.createMany({ data: memberRows });
      return tx.product.findFirst({
        where: { id: created.id, tenantId },
        include: {
          variants: { orderBy: { id: "asc" } },
          comboOptions: true,
          comboCategoryOptions: true,
        },
      });
    }

    return created;
  });

  await invalidateProductsCache(tenantId);
  const [colored] = await attachVariantColors(tenantId, [result]);
  return colored;
}
