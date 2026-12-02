import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";
import { QTY_EPS } from "../../../shared/domain/sale-unit.js";
import { invalidateProductsCache } from "../products/products.service.js";

/**
 * Trae, para un conjunto de `productIds` del tenant, los escalones (`tiers`) de su
 * descuento ACTIVO (si tiene uno). `client` es `prisma` o un cliente de transacción — se
 * llama tanto desde `priceItems` (dentro de tx) como desde el carrito (sin tx).
 * Devuelve `Map<productId, tiers[]>` con `tiers` ordenados ascendente por `minQty`;
 * un producto sin descuento activo simplemente no aparece en el Map.
 */
export async function getDiscountTiersByProduct(client, tenantId, productIds) {
  const links = await client.discountProduct.findMany({
    where: { tenantId, productId: { in: productIds }, discount: { isActive: true } },
    include: { discount: { include: { tiers: { orderBy: { minQty: "asc" } } } } },
  });

  const map = new Map();
  for (const link of links) {
    // Invariante de escritura: a lo sumo un descuento activo por producto (ver
    // ensureNoActiveDiscountConflict). Si por algún motivo hubiera más de una, no
    // rompemos el pricing: concatenamos y reordenamos en vez de tirar error acá.
    const existing = map.get(link.productId) ?? [];
    const merged = [...existing, ...link.discount.tiers].sort((a, b) => a.minQty - b.minQty);
    map.set(link.productId, merged);
  }
  return map;
}

/**
 * Escalón con mayor `minQty` que `quantity` todavía cumple, o `null` si ninguno.
 *
 * `quantity` puede ser una suma de cantidades fraccionadas (3 kg armados de 1,5 + 1,5),
 * así que la comparación lleva tolerancia: sin ella, un 2.9999999999999996 pierde el
 * escalón de "3 o más" y el cliente no ve el descuento que le corresponde.
 */
export function pickDiscountTier(tiers, quantity) {
  let best = null;
  for (const tier of tiers ?? []) {
    if (quantity + QTY_EPS >= tier.minQty && (!best || tier.minQty > best.minQty)) {
      best = tier;
    }
  }
  return best;
}

/** Aplica el descuento del escalón a un precio unitario, redondeado a 2 decimales. */
export function applyDiscountTier(unitPrice, tier) {
  if (!tier) return unitPrice;
  return roundMoney(unitPrice * (1 - tier.discountPercentage / 100));
}

function validateTiers(tiers) {
  const seenMinQty = new Set();
  let prevMinQty = -Infinity;
  let prevDiscount = -Infinity;

  for (const tier of tiers) {
    if (seenMinQty.has(tier.minQty)) {
      throw createError(
        "No puede haber dos escalones con la misma cantidad mínima",
        "PROMO_TIER_DUPLICATE_MINQTY",
        400
      );
    }
    seenMinQty.add(tier.minQty);
  }

  const sorted = [...tiers].sort((a, b) => a.minQty - b.minQty);
  for (const tier of sorted) {
    if (tier.minQty <= prevMinQty || tier.discountPercentage <= prevDiscount) {
      throw createError(
        "El porcentaje de descuento debe crecer junto con la cantidad mínima",
        "PROMO_TIER_NOT_INCREASING",
        400
      );
    }
    prevMinQty = tier.minQty;
    prevDiscount = tier.discountPercentage;
  }
}

async function validateProducts(tx, tenantId, productIds) {
  const products = await tx.product.findMany({
    where: { id: { in: productIds }, tenantId },
    select: { id: true, type: true },
  });

  const foundIds = new Set(products.map((p) => p.id));
  const missing = productIds.filter((id) => !foundIds.has(id));
  if (missing.length) {
    const error = createError("Producto no encontrado", "PRODUCT_NOT_FOUND", 404);
    error.details = { productIds: missing };
    throw error;
  }

  const comboIds = products.filter((p) => p.type !== "PRODUCTO").map((p) => p.id);
  if (comboIds.length) {
    const error = createError(
      "Solo los productos pueden tener descuentos por cantidad (ni combos ni servicios)",
      "PROMO_PRODUCT_TYPE_NOT_ALLOWED",
      400
    );
    error.details = { productIds: comboIds };
    throw error;
  }
}

/**
 * Un producto puede estar a lo sumo en un descuento ACTIVO a la vez — evita ambigüedad
 * de qué escalón aplica. Solo se chequea si el descuento resultante queda activo.
 */
async function ensureNoActiveDiscountConflict(tx, tenantId, productIds, { excludeDiscountId } = {}) {
  const conflict = await tx.discountProduct.findFirst({
    where: {
      tenantId,
      productId: { in: productIds },
      discount: {
        isActive: true,
        ...(excludeDiscountId != null ? { id: { not: excludeDiscountId } } : {}),
      },
    },
    select: { productId: true, discountId: true },
  });

  if (conflict) {
    const error = createError(
      "Ese producto ya tiene un descuento activo",
      "PROMO_PRODUCT_ALREADY_LINKED",
      409
    );
    // `conflictingPromoId` y los códigos `PROMO_*` son contrato con el front: la API
    // sigue hablando de promos hasta que el front migre.
    error.details = { productId: conflict.productId, conflictingPromoId: conflict.discountId };
    throw error;
  }
}

const discountInclude = {
  tiers: { orderBy: { minQty: "asc" } },
  products: { include: { product: { select: { id: true, name: true, img: true } } } },
};

export const DiscountModel = {
  async getAll({ tenantId, isActive, productId, limit = 10, offset = 0 }) {
    const where = { tenantId };
    if (isActive !== undefined) where.isActive = isActive;
    if (productId !== undefined) where.products = { some: { productId } };

    return prisma.discount.findMany({
      where,
      include: discountInclude,
      orderBy: { id: "desc" },
      take: limit,
      skip: offset,
    });
  },

  async getById({ tenantId, id }) {
    const discount = await prisma.discount.findFirst({
      where: { id, tenantId },
      include: discountInclude,
    });

    if (!discount) {
      throw createError("El descuento no existe", "PROMO_NOT_FOUND", 404);
    }

    return discount;
  },

  async create({ tenantId, name, description, isActive = true, tiers, productIds }) {
    validateTiers(tiers);

    const result = await prisma.$transaction(async (tx) => {
      await validateProducts(tx, tenantId, productIds);
      if (isActive) {
        await ensureNoActiveDiscountConflict(tx, tenantId, productIds);
      }

      const discount = await tx.discount.create({
        data: { tenantId, name, description: description ?? null, isActive },
      });

      await tx.discountTier.createMany({
        data: tiers.map((t) => ({
          tenantId,
          discountId: discount.id,
          minQty: t.minQty,
          discountPercentage: t.discountPercentage,
        })),
      });
      await tx.discountProduct.createMany({
        data: productIds.map((productId) => ({ tenantId, discountId: discount.id, productId })),
      });

      return tx.discount.findFirst({ where: { id: discount.id }, include: discountInclude });
    });

    await invalidateProductsCache(tenantId);
    return result;
  },

  async edit({ tenantId, id, name, description, isActive, tiers, productIds }) {
    const result = await prisma.$transaction(async (tx) => {
      const discount = await tx.discount.findFirst({
        where: { id, tenantId },
        include: { products: true },
      });

      if (!discount) {
        throw createError("El descuento no existe", "PROMO_NOT_FOUND", 404);
      }

      if (tiers !== undefined) {
        validateTiers(tiers);
      }

      const effectiveProductIds = productIds ?? discount.products.map((p) => p.productId);
      const effectiveIsActive = isActive ?? discount.isActive;

      if (productIds !== undefined) {
        await validateProducts(tx, tenantId, productIds);
      }
      if (effectiveIsActive) {
        await ensureNoActiveDiscountConflict(tx, tenantId, effectiveProductIds, {
          excludeDiscountId: id,
        });
      }

      await tx.discount.update({
        where: { id },
        data: {
          ...(name !== undefined && { name }),
          ...(description !== undefined && { description }),
          ...(isActive !== undefined && { isActive }),
        },
      });

      if (tiers !== undefined) {
        await tx.discountTier.deleteMany({ where: { discountId: id } });
        await tx.discountTier.createMany({
          data: tiers.map((t) => ({
            tenantId,
            discountId: id,
            minQty: t.minQty,
            discountPercentage: t.discountPercentage,
          })),
        });
      }

      if (productIds !== undefined) {
        await tx.discountProduct.deleteMany({ where: { discountId: id } });
        await tx.discountProduct.createMany({
          data: productIds.map((productId) => ({ tenantId, discountId: id, productId })),
        });
      }

      return tx.discount.findFirst({ where: { id }, include: discountInclude });
    });

    await invalidateProductsCache(tenantId);
    return result;
  },

  async delete({ tenantId, id }) {
    const discount = await prisma.discount.findFirst({ where: { id, tenantId } });

    if (!discount) {
      throw createError("El descuento no existe", "PROMO_NOT_FOUND", 404);
    }

    const result = await prisma.discount.delete({ where: { id } });
    await invalidateProductsCache(tenantId);
    return result;
  },
};
