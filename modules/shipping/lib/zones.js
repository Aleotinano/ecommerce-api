import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { invalidateTenantConfigCache } from "../../tenants/tenant-config.service.js";

const ZONE_SELECT = {
  id: true,
  name: true,
  polygon: true,
  price: true,
  isActive: true,
};

/** Las que cotizan. `client` es `prisma` o una transacción, igual que `getDeliveryTiers`. */
export async function getActiveZones(client, tenantId) {
  return client.deliveryZone.findMany({
    where: { tenantId, isActive: true },
    orderBy: { id: "asc" },
    select: ZONE_SELECT,
  });
}

// Una zona sin precio cobra por los escalones: sin origen o sin escalones, su primer
// pedido fallaría en el checkout del cliente y no acá, donde se puede corregir.
async function assertDistancePricing(tx, tenantId) {
  const [config, tiers] = await Promise.all([
    tx.tenantConfig.findUnique({ where: { tenantId }, select: { deliveryOriginLat: true } }),
    tx.deliveryTier.count({ where: { tenantId } }),
  ]);

  if (config?.deliveryOriginLat == null || tiers === 0) {
    throw createError(
      "Para cobrar por distancia primero cargá desde dónde sale el reparto y los precios por kilómetro",
      "DELIVERY_ZONE_NEEDS_TIERS",
      409
    );
  }
}

async function findZone(tx, tenantId, zoneId) {
  const zone = await tx.deliveryZone.findFirst({
    where: { id: zoneId, tenantId },
    select: ZONE_SELECT,
  });
  if (!zone) throw createError("La zona no existe", "DELIVERY_ZONE_NOT_FOUND", 404);
  return zone;
}

export const DeliveryZoneModel = {
  async list({ tenantId }) {
    return prisma.deliveryZone.findMany({
      where: { tenantId },
      orderBy: { id: "asc" },
      select: ZONE_SELECT,
    });
  },

  async create({ tenantId, data }) {
    return prisma.$transaction(async (tx) => {
      if (data.price === null) await assertDistancePricing(tx, tenantId);
      return tx.deliveryZone.create({ data: { ...data, tenantId }, select: ZONE_SELECT });
    });
  },

  async update({ tenantId, zoneId, data }) {
    return prisma.$transaction(async (tx) => {
      await findZone(tx, tenantId, zoneId);
      if (data.price === null) await assertDistancePricing(tx, tenantId);
      return tx.deliveryZone.update({ where: { id: zoneId }, data, select: ZONE_SELECT });
    });
  },

  /**
   * Borrar la última apaga el corte por zonas: prendido y sin ninguna, la tienda
   * rechazaría todas las direcciones. Pausarlas todas, en cambio, sí deja de repartir.
   */
  async remove({ tenantId, zoneId }) {
    const zonesEnabled = await prisma.$transaction(async (tx) => {
      await findZone(tx, tenantId, zoneId);
      await tx.deliveryZone.delete({ where: { id: zoneId } });

      if ((await tx.deliveryZone.count({ where: { tenantId } })) === 0) {
        await tx.tenantConfig.updateMany({
          where: { tenantId },
          data: { deliveryZonesEnabled: false },
        });
      }

      const config = await tx.tenantConfig.findUnique({
        where: { tenantId },
        select: { deliveryZonesEnabled: true },
      });
      return config?.deliveryZonesEnabled ?? false;
    });

    await invalidateTenantConfigCache(tenantId);
    return { zonesEnabled };
  },
};
