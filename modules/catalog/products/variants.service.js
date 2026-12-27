import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { generateUniqueVariantSku } from "./lib/sku.js";
import { TenantAttributeModel } from "../../tenants/tenant-attributes.service.js";
import {
  attachVariantColors,
  getAttributeKeysForCategory,
  registerVariantValues,
} from "../categories/lib/attributes.js";
import { invalidateProductsCache } from "./lib/cache.js";

const ensureProductIsNotCombo = async (tenantId, productId) => {
  const product = await prisma.product.findFirst({
    where: { id: productId, tenantId },
    select: { id: true, name: true, type: true, categoryId: true },
  });

  if (!product) {
    throw createError("Producto no encontrado", "PRODUCT_NOT_FOUND", 404);
  }
  if (product.type === "COMBO") {
    throw createError(
      "Un combo no admite variantes",
      "PRODUCT_IS_COMBO",
      400
    );
  }

  return product;
};

// Si el borrado/desactivación de una variante se lleva puesta la principal
// (`isDefault`), promueve la de menor id entre las que queden ACTIVAS — así una
// línea sin variantId explícito (ver `resolveVariantForProduct`) siempre resuelve a
// algo vendible. No-op si no queda ninguna activa (el producto entra en el mismo
// estado transitorio "sin variante disponible" que uno recién creado).
const promoteNewDefault = async (tx, { tenantId, productId }) => {
  const candidate = await tx.productVariant.findFirst({
    where: { tenantId, productId, isActive: true },
    orderBy: { id: "asc" },
  });

  if (candidate) {
    await tx.productVariant.update({
      where: { id: candidate.id },
      data: { isDefault: true },
    });
  }
};

// Valida contra el catálogo del tenant, normaliza (orden de keys estable) y suma a la
// categoría los valores que todavía no estaban en su lista.
const resolveAttributes = async ({ tenantId, categoryId, attributes, colors }) => {
  const validated = await TenantAttributeModel.validateAttributes({
    tenantId,
    attributes,
    allowedKeys: await getAttributeKeysForCategory(prisma, tenantId, categoryId),
  });
  const [canonical] = await registerVariantValues(prisma, {
    tenantId,
    categoryId,
    variants: [{ attributes: validated, colors }],
  });
  return canonical;
};

const withColors = async (tenantId, categoryId, variant) => {
  const [{ variants }] = await attachVariantColors(tenantId, [{ categoryId, variants: [variant] }]);
  return variants[0];
};

export const VariantModel = {
  async getVariants({ tenantId, productId }) {
    const product = await prisma.product.findFirst({
      where: { id: productId, tenantId },
      include: {
        variants: { orderBy: { id: "asc" } },
      },
    });

    if (!product) {
      throw createError("Producto no encontrado", "PRODUCT_NOT_FOUND", 404);
    }

    const [{ variants }] = await attachVariantColors(tenantId, [product]);
    return variants;
  },

  // Listado cross-producto (tabulado "Variantes" del admin): todas las variantes
  // del tenant con el producto padre embebido, para no requerir una segunda
  // consulta por variante al renderizar la lista.
  async getAllForTenant({ tenantId, productId, name, limit, offset }) {
    const where = { tenantId };
    if (productId !== undefined) where.productId = productId;
    if (name) where.product = { name: { contains: name, mode: "insensitive" } };

    return prisma.productVariant.findMany({
      where,
      include: {
        // `saleUnitLabel` es un campo computado (ver shared/infra/prisma.js) y un `select` es una
        // lista cerrada: no lo hereda, hay que pedirlo. Va con `saleUnit` porque este
        // tabulado lista el precio de cada variante, y sin la unidad ese número dice
        // otra cosa ("18000" no es lo mismo si es por kilo).
        product: {
          select: {
            id: true,
            name: true,
            img: true,
            type: true,
            saleUnit: true,
            saleUnitLabel: true,
            saleUnitStep: true,
          },
        },
      },
      take: limit,
      skip: offset,
      orderBy: { id: "asc" },
    });
  },

  async getByIdForManagement({ tenantId, productId, variantId }) {
    const variant = await prisma.productVariant.findFirst({
      where: { id: variantId, productId, tenantId },
    });

    if (!variant) {
      throw createError("Variante no encontrada", "VARIANT_NOT_FOUND", 404);
    }

    return variant;
  },

  async createVariant({
    tenantId,
    productId,
    attributes,
    colors,
    price,
    stock,
    img,
    imgPublicId,
    isActive,
  }) {
    const product = await ensureProductIsNotCombo(tenantId, productId);

    // La variante de un SERVICIO no tiene stock (ver `resolveProductStock`); la de
    // un PRODUCTO sí, y el schema ya no lo exige porque no conoce el tipo.
    if (product.type === "PRODUCTO" && stock === undefined) {
      throw createError("El stock es requerido", "STOCK_REQUIRED", 400);
    }

    const normalizedAttributes = await resolveAttributes({
      tenantId,
      categoryId: product.categoryId,
      attributes,
      colors,
    });

    const sku = await generateUniqueVariantSku({
      prisma,
      tenantId,
      productName: product.name,
    });

    // La primera variante de un producto (alta en 2 pasos: producto "vacío" ->
    // agregar variante principal) es automáticamente la default — no depende de
    // que el caller lo pida.
    const existingCount = await prisma.productVariant.count({
      where: { tenantId, productId },
    });

    const created = await prisma.productVariant.create({
      data: {
        tenantId,
        productId,
        attributes: normalizedAttributes,
        price,
        stock: product.type === "SERVICIO" ? 0 : stock,
        sku,
        img: img ?? null,
        imgPublicId: imgPublicId ?? null,
        isActive: isActive ?? true,
        isDefault: existingCount === 0,
      },
    });

    await invalidateProductsCache(tenantId);
    return withColors(tenantId, product.categoryId, created);
  },

  async editVariant(
    { tenantId, productId, variantId },
    { attributes, colors, price, stock, img, imgPublicId, isActive }
  ) {
    const product = await ensureProductIsNotCombo(tenantId, productId);
    const existing = await this.getByIdForManagement({ tenantId, productId, variantId });

    // `attributes` reemplaza el objeto completo (semántica PUT del campo).
    const normalizedAttributes =
      attributes !== undefined
        ? await resolveAttributes({
            tenantId,
            categoryId: product.categoryId,
            attributes,
            colors,
          })
        : undefined;

    // Desactivar la última variante activa de un producto lo dejaría invendible —
    // misma guarda que en `deleteVariant`.
    if (isActive === false && existing.isActive) {
      await ensureNotLastActiveVariant({ tenantId, productId, variantId });
    }

    const deactivatingDefault = isActive === false && existing.isActive && existing.isDefault;

    const updateData = Object.fromEntries(
      Object.entries({
        attributes: normalizedAttributes,
        price,
        stock,
        img,
        imgPublicId,
        isActive,
      }).filter(([, value]) => value !== undefined)
    );
    // Una variante inactiva no puede seguir siendo la default (dejaría de ser
    // resoluble por `resolveVariantForProduct` para un add-to-cart sin elección).
    if (deactivatingDefault) {
      updateData.isDefault = false;
    }

    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.productVariant.update({
        where: { id: variantId },
        data: updateData,
      });

      if (deactivatingDefault) {
        await promoteNewDefault(tx, { tenantId, productId });
      }

      return result;
    });

    await invalidateProductsCache(tenantId);
    return withColors(tenantId, product.categoryId, updated);
  },

  async deleteVariant({ tenantId, productId, variantId }) {
    await ensureProductIsNotCombo(tenantId, productId);
    const existing = await this.getByIdForManagement({ tenantId, productId, variantId });
    await ensureNotLastActiveVariant({ tenantId, productId, variantId });

    const deleted = await prisma.$transaction(async (tx) => {
      const result = await tx.productVariant.delete({ where: { id: variantId } });

      if (existing.isDefault) {
        await promoteNewDefault(tx, { tenantId, productId });
      }

      return result;
    });

    await invalidateProductsCache(tenantId);
    return deleted;
  },
};

// Bloquea borrar/desactivar la última variante ACTIVA de un producto: lo dejaría
// sin forma de venderse (todo PRODUCTO depende de su(s) variante(s) para precio y
// stock, no tiene columnas propias de respaldo).
async function ensureNotLastActiveVariant({ tenantId, productId, variantId }) {
  const activeCount = await prisma.productVariant.count({
    where: { tenantId, productId, isActive: true },
  });

  const targetIsTheOnlyActiveOne = activeCount === 1;
  if (!targetIsTheOnlyActiveOne) return;

  const target = await prisma.productVariant.findUnique({
    where: { id: variantId },
    select: { isActive: true },
  });

  if (target?.isActive) {
    throw createError(
      "No se puede borrar/desactivar la última variante activa del producto",
      "CANNOT_DELETE_LAST_VARIANT",
      409
    );
  }
}
