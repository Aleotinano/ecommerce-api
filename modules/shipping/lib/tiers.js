import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";

/**
 * `client` es `prisma` o un cliente de transacción — mismo patrón que
 * `getDiscountTiersByProduct` (modules/catalog/discounts/discounts.service.js), para poder llamarse tanto
 * dentro de una tx de checkout como fuera de ella.
 */
export async function getDeliveryTiers(client, tenantId) {
  return client.deliveryTier.findMany({
    where: { tenantId },
    orderBy: { maxKm: "asc" },
    select: { id: true, maxKm: true, price: true },
  });
}

/**
 * Valida el SET COMPLETO de escalones antes de reemplazarlo: la invariante
 * ("maxKm creciente, price creciente, sin duplicados") es una propiedad del
 * conjunto, no de la fila — con altas/bajas una por una habría estados
 * intermedios inválidos. Molde: `validateTiers` en modules/catalog/discounts/discounts.service.js.
 */
function validateTiers(tiers) {
  const seenMaxKm = new Set();
  for (const tier of tiers) {
    if (seenMaxKm.has(tier.maxKm)) {
      throw createError(
        "No puede haber dos escalones con la misma distancia máxima",
        "DELIVERY_TIER_DUPLICATE_MAXKM",
        400
      );
    }
    seenMaxKm.add(tier.maxKm);
  }

  const sorted = [...tiers].sort((a, b) => a.maxKm - b.maxKm);
  let prevMaxKm = -Infinity;
  let prevPrice = -Infinity;
  for (const tier of sorted) {
    if (tier.maxKm <= prevMaxKm || tier.price <= prevPrice) {
      throw createError(
        "El precio debe crecer junto con la distancia máxima de cada escalón",
        "DELIVERY_TIER_NOT_INCREASING",
        400
      );
    }
    prevMaxKm = tier.maxKm;
    prevPrice = tier.price;
  }
}

export const DeliveryTierModel = {
  async get({ tenantId }) {
    return getDeliveryTiers(prisma, tenantId);
  },

  /**
   * El `deleteMany` va con `tenantId` en el `where` — sin eso borraría los escalones de TODOS los
   * tenants (es el mismo riesgo de aislamiento que el `deleteMany` de
   * `DiscountModel.edit`, pero acá no hay un `discountId` que lo acote solo).
   */
  async replace({ tenantId, tiers }) {
    validateTiers(tiers);

    return prisma.$transaction(async (tx) => {
      if (!tiers.length && (await tx.deliveryZone.count({ where: { tenantId, price: null } }))) {
        throw createError(
          "Hay zonas de envío que cobran por distancia: ponéles un precio fijo antes de borrar los escalones",
          "DELIVERY_TIERS_IN_USE",
          409
        );
      }

      await tx.deliveryTier.deleteMany({ where: { tenantId } });
      if (tiers.length) {
        await tx.deliveryTier.createMany({
          data: tiers.map((t) => ({ tenantId, maxKm: t.maxKm, price: t.price })),
        });
      }
      return getDeliveryTiers(tx, tenantId);
    });
  },
};
