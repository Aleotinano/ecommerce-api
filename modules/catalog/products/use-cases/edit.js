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
import { getByIdForManagement } from "./reads.js";
import {
  attachVariantColors,
  getAttributeKeysForCategory,
  reconcileVariantAttributes,
} from "../../categories/lib/attributes.js";

export async function edit(
  { tenantId, id },
  {
    name,
    description,
    categoryId,
    price,
    saleUnit,
    img,
    imgPublicId,
    isActive,
    type,
    variants,
    comboMinItems,
    comboMaxItems,
    comboOptions,
    comboCategoryOptions,
    serviceRecipient,
    serviceRecipientLabel,
    prepTimeValue,
    prepTimeUnit,
    confirmHide,
  }
) {
  const existing = await getByIdForManagement({ tenantId, id });
  const targetCategoryId = categoryId !== undefined ? categoryId : existing.categoryId;
  const isCategoryChange = targetCategoryId !== existing.categoryId;

  if (isCategoryChange && !(Array.isArray(variants) && variants.length > 0)) {
    await prisma.$transaction((tx) =>
      reconcileVariantAttributes(tx, {
        tenantId,
        productIds: [id],
        categoryFor: () => targetCategoryId,
        confirmHide,
        dryRun: true,
      })
    );
  }

  const currentType = existing.type;
  const targetType = type ?? currentType;
  const isTypeChange = type !== undefined && type !== currentType;

  // Con cambio de tipo, la categoría que ya tenía también tiene que servirle.
  if (categoryId !== undefined || isTypeChange) {
    await ensureCategoryFitsProduct(
      tenantId,
      categoryId !== undefined ? categoryId : existing.categoryId,
      targetType
    );
  }

  // El schema solo puede rechazar estos campos cuando `type` viene en el body; el
  // tipo actual lo conoce recién el service.
  if (
    targetType !== "SERVICIO" &&
    (serviceRecipient != null || serviceRecipientLabel != null)
  ) {
    throw createError(
      "serviceRecipient y serviceRecipientLabel solo aplican a servicios",
      "SERVICE_FIELDS_NOT_ALLOWED",
      400
    );
  }

  if (targetType === "COMBO" && comboOptions !== undefined) {
    await ensureComboOptionsValid(tenantId, comboOptions, id);
  }
  if (targetType === "COMBO" && comboCategoryOptions !== undefined) {
    await ensureComboCategoryOptionsValid(tenantId, comboCategoryOptions, id);
  }
  if (
    targetType === "COMBO" &&
    (comboOptions !== undefined || comboCategoryOptions !== undefined)
  ) {
    const categoryRules =
      comboCategoryOptions ??
      (await prisma.comboAllowedCategory.findMany({
        where: { comboProductId: id, tenantId, isActive: true },
        select: { minQty: true, maxQty: true },
      }));
    const standaloneRules =
      comboOptions ??
      (await prisma.comboAllowedProduct.findMany({
        where: { comboProductId: id, tenantId, isActive: true, comboAllowedCategoryId: null },
        select: { minQty: true, maxQty: true },
      }));
    if (categoryRules.length > 0 || isFixedComboOptions(standaloneRules)) {
      ({ comboMinItems, comboMaxItems } = deriveComboRange(categoryRules, standaloneRules));
    }
  }

  // Transición PRODUCTO/SERVICIO -> COMBO: desactiva (nunca borra) lo que deja de
  // aplicar — por integridad de OrderItem históricos que puedan referenciarlo.
  // `isDefault` se preserva (no se limpia) para poder reactivar la misma variante si
  // el producto vuelve a tener variantes más adelante (ver más abajo).
  //
  // PRODUCTO <-> SERVICIO no toca las variantes: las dos formas se pricean igual. El
  // stock que tuviera un producto queda guardado sin uso mientras sea servicio, y un
  // servicio que pasa a producto arranca con el 0 de sus variantes — hay que cargarlo.
  if (isTypeChange) {
    if (usesVariants(currentType) && !usesVariants(targetType)) {
      await prisma.productVariant.updateMany({
        where: { productId: id, isActive: true },
        data: { isActive: false },
      });
    }
    if (currentType === "COMBO" && targetType !== "COMBO") {
      await prisma.comboAllowedProduct.updateMany({
        where: { comboProductId: id, isActive: true },
        data: { isActive: false },
      });
      await prisma.comboAllowedCategory.updateMany({
        where: { comboProductId: id, isActive: true },
        data: { isActive: false },
      });
    }
  }

  if (targetType === "COMBO") {
    const willHavePrice = price !== undefined || (!isTypeChange && existing.price != null);
    if (!willHavePrice) {
      throw createError(
        "El precio es requerido para un combo",
        "PRICE_REQUIRED",
        400
      );
    }
  }

  let newVariants;
  // Al volver a PRODUCTO/SERVICIO desde COMBO reactivamos la que era default (si
  // había alguna) en vez de exigir variantes nuevas — un combo sin componentes
  // propios vuelve al mismo estado transitorio "sin variante todavía" que un alta.
  if (currentType === "COMBO" && usesVariants(targetType) && isTypeChange) {
    const previousDefault = existing.variants.find((v) => v.isDefault);
    if (previousDefault) {
      await prisma.productVariant.update({
        where: { id: previousDefault.id },
        data: { isActive: true },
      });
    }
  }

  if (usesVariants(targetType) && Array.isArray(variants) && variants.length > 0) {
    if (targetType === "PRODUCTO" && variants.some((variant) => variant.stock === undefined)) {
      throw createError("El stock es requerido", "STOCK_REQUIRED", 400);
    }
    newVariants = await buildVariantsWithSku({
      tenantId,
      categoryId: targetCategoryId,
      allowedKeys: await getAttributeKeysForCategory(prisma, tenantId, targetCategoryId),
      productName: existing.name,
      variants: variants.map((variant) =>
        targetType === "SERVICIO" ? { ...variant, stock: 0 } : variant
      ),
    });
  }

  const data = {
    name,
    description,
    categoryId,
    price: targetType === "COMBO" ? price : isTypeChange ? null : undefined,
    // Espejo del ternario de `price`, con UNIT donde aquel pone null: la columna es
    // NOT NULL, así que "volver al default" acá es UNIT, no ausencia. Al pasar a COMBO
    // se resetea (un producto que se vendía por kilo y se convierte en combo deja de
    // venderse por kilo); si ya era COMBO, `undefined` = no tocar, que es lo que
    // ignora el request que entre por el costado del Zod.
    saleUnit: targetType === "PRODUCTO" ? saleUnit : isTypeChange ? DEFAULT_SALE_UNIT : undefined,
    img,
    imgPublicId,
    isActive,
    type,
    isCombo: type !== undefined ? targetType === "COMBO" : undefined,
    comboMinItems:
      targetType === "COMBO" ? comboMinItems : isTypeChange ? null : undefined,
    comboMaxItems:
      targetType === "COMBO" ? comboMaxItems : isTypeChange ? null : undefined,
    // Al volverse servicio sin decir para quién, queda DIRECTO (mismo default que
    // el alta); al dejar de serlo se limpian.
    serviceRecipient:
      targetType === "SERVICIO"
        ? serviceRecipient ?? (isTypeChange ? "DIRECTO" : undefined)
        : isTypeChange
          ? null
          : undefined,
    serviceRecipientLabel:
      targetType === "SERVICIO" ? serviceRecipientLabel : isTypeChange ? null : undefined,
    prepTimeValue,
    prepTimeUnit,
  };

  const updateData = Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined)
  );

  if (newVariants) {
    // Si el producto no tenía NINGUNA variante marcada default todavía (alta en 2
    // pasos, o un combo que nunca fue PRODUCTO), la primera que se agrega ahora lo
    // es. Se chequea contra `existing` (estado ANTES de esta edición) para no
    // pisar una default reactivada más arriba (transición COMBO -> PRODUCTO).
    const hasDefault = existing.variants.some((v) => v.isDefault);
    updateData.variants = {
      create: newVariants.map((variant, index) =>
        toVariantCreateData(tenantId, variant, !hasDefault && index === 0)
      ),
    };
  }

  // `comboOptions`/`comboCategoryOptions` reemplazan la whitelist completa (no hay
  // merge incremental en v1): borran las reglas actuales y crean las nuevas en una
  // transacción. Cada whitelist se toca solo si vino en el request (independientes
  // entre sí): `comboOptions` maneja SOLO las filas standalone (comboAllowedCategoryId
  // null) y `comboCategoryOptions` las reglas de categoría + sus miembros (que caen
  // por cascade al borrar la regla). Si vinieron las dos se aplican atómicamente.
  if (comboOptions !== undefined || comboCategoryOptions !== undefined) {
    await prisma.$transaction(async (tx) => {
      if (comboOptions !== undefined) {
        await tx.comboAllowedProduct.deleteMany({
          where: { comboProductId: id, comboAllowedCategoryId: null },
        });
        if (comboOptions.length) {
          await tx.comboAllowedProduct.createMany({
            data: comboOptions.map((option) => ({
              tenantId,
              comboProductId: id,
              allowedProductId: option.allowedProductId,
              allowedVariantId: option.allowedVariantId ?? null,
              allowedAttributes: fixedAttributesData(option.allowedAttributes),
              minQty: option.minQty ?? 0,
              maxQty: option.maxQty ?? null,
            })),
          });
        }
      }
      if (comboCategoryOptions !== undefined) {
        // El deleteMany cascadea los miembros (FK ON DELETE CASCADE).
        await tx.comboAllowedCategory.deleteMany({ where: { comboProductId: id } });
        if (comboCategoryOptions.length) {
          const createdRules = await Promise.all(
            comboCategoryOptions.map((option) =>
              tx.comboAllowedCategory.create({
                data: {
                  tenantId,
                  comboProductId: id,
                  categoryId: option.categoryId,
                  minQty: option.minQty ?? 0,
                  maxQty: option.maxQty ?? null,
                },
              })
            )
          );
          const memberRows = buildComboMemberRows({
            tenantId,
            comboProductId: id,
            comboCategoryOptions,
            createdRules,
          });
          if (memberRows.length) {
            // Si algún miembro tenía una regla standalone legacy (FK null), la fila
            // miembro la reemplaza — sin esto chocaría el @@unique(combo, producto).
            await tx.comboAllowedProduct.deleteMany({
              where: {
                comboProductId: id,
                allowedProductId: { in: memberRows.map((row) => row.allowedProductId) },
              },
            });
            await tx.comboAllowedProduct.createMany({ data: memberRows });
          }
        }
      }
    });
  }

  const update = prisma.product.update({
    where: { id },
    data: updateData,
    include: {
      variants: {
        where: { isActive: true },
        orderBy: { id: "asc" },
      },
      comboOptions: true,
      comboCategoryOptions: true,
    },
  });

  const [result] = isTypeChange
    ? await prisma.$transaction([update, removeCartLinesBrokenByTypeChange(tenantId, id)])
    : [await update];

  if (isCategoryChange) {
    await prisma.$transaction((tx) =>
      reconcileVariantAttributes(tx, { tenantId, productIds: [id], confirmHide: true })
    );
    result.variants = await prisma.productVariant.findMany({
      where: { tenantId, productId: id, isActive: true },
      orderBy: { id: "asc" },
    });
  }

  await invalidateProductsCache(tenantId);
  const [colored] = await attachVariantColors(tenantId, [result]);
  return colored;
}

// Una línea de carrito guarda la forma del tipo con que se agregó (variante, turno o
// selección de combo), y el checkout la revalida contra el tipo nuevo: sin esto el
// cliente queda con un carrito que no puede pagar ni arreglar. Se borran en vez de
// bloquear el cambio con un 409 porque los carritos de invitado abandonados nunca se
// vacían y dejarían al admin trabado para siempre.
function removeCartLinesBrokenByTypeChange(tenantId, productId) {
  return prisma.cartItem.deleteMany({
    where: {
      cart: { tenantId },
      OR: [
        { productId },
        { comboSelection: { array_contains: [{ productId }] } },
      ],
    },
  });
}
