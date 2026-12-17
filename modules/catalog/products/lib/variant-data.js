import prisma from "../../../../shared/infra/prisma.js";
import { TenantAttributeModel } from "../../../tenants/tenant-attributes.service.js";
import { generateUniqueVariantSku } from "./sku.js";

// Punto único por el que pasan las variantes embebidas de create/edit: además del
// sku, valida y normaliza sus `attributes` contra el catálogo del tenant.
export const buildVariantsWithSku = async ({ tenantId, productName, variants, allowedKeys }) => {
  const reservedSkus = new Set();
  return Promise.all(
    variants.map(async (variant) => ({
      ...variant,
      attributes: await TenantAttributeModel.validateAttributes({
        tenantId,
        attributes: variant.attributes,
        allowedKeys,
      }),
      sku: await generateUniqueVariantSku({ prisma, tenantId, productName, reservedSkus }),
    }))
  );
};

export const toVariantCreateData = (tenantId, variant, isDefault = false) => ({
  tenantId,
  attributes: variant.attributes ?? {},
  price: variant.price,
  stock: variant.stock,
  sku: variant.sku,
  img: variant.img ?? null,
  imgPublicId: variant.imgPublicId ?? null,
  isActive: variant.isActive ?? true,
  isDefault,
});
