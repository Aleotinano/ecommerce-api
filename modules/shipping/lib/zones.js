import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { invalidateTenantConfigCache } from "../../tenants/tenant-config.service.js";
import { shapesOverlap } from "./overlap.js";

const ZONE_SELECT = {
  id: true,
  name: true,
  delivers: true,
  price: true,
  color: true,
  departments: true,
  shape: true,
  isActive: true,
};

const LIST_ORDER = [{ position: "asc" }, { id: "asc" }];

/** Todas, también las pausadas. `client` es `prisma` o una transacción. */
export async function getZones(client, tenantId) {
  return client.deliveryZone.findMany({
    where: { tenantId },
    orderBy: { id: "asc" },
    select: ZONE_SELECT,
  });
}

async function findZone(tx, tenantId, zoneId) {
  const zone = await tx.deliveryZone.findFirst({
    where: { id: zoneId, tenantId },
    select: ZONE_SELECT,
  });
  if (!zone) throw createError("La zona no existe", "DELIVERY_ZONE_NOT_FOUND", 404);
  return zone;
}

/** Una de «no entregás» sí puede ir encima de una donde se entrega: está para eso. */
async function assertFree(tx, tenantId, { shape, delivers, exceptId }) {
  const neighbors = await tx.deliveryZone.findMany({
    where: { tenantId, delivers, ...(exceptId && { id: { not: exceptId } }) },
    select: { id: true, name: true, shape: true },
  });
  const hit = neighbors.find((zone) => shapesOverlap(shape, zone.shape));
  if (!hit) return;

  throw createError(`La zona se pisa con «${hit.name}»`, "DELIVERY_ZONE_OVERLAP", 409, {
    zone: { id: hit.id, name: hit.name },
  });
}

export const DeliveryZoneModel = {
  async list({ tenantId }) {
    return prisma.deliveryZone.findMany({
      where: { tenantId },
      orderBy: LIST_ORDER,
      select: ZONE_SELECT,
    });
  },

  async create({ tenantId, data }) {
    return prisma.$transaction(async (tx) => {
      await assertFree(tx, tenantId, data);
      const { _max } = await tx.deliveryZone.aggregate({
        where: { tenantId },
        _max: { position: true },
      });
      return tx.deliveryZone.create({
        data: { ...data, tenantId, position: (_max.position ?? -1) + 1 },
        select: ZONE_SELECT,
      });
    });
  },

  /** Las que no vienen, porque se crearon en otra pestaña, quedan al final. */
  async reorder({ tenantId, zoneIds }) {
    await prisma.$transaction(async (tx) => {
      const zones = await tx.deliveryZone.findMany({
        where: { tenantId },
        orderBy: LIST_ORDER,
        select: { id: true, position: true },
      });
      const byId = new Map(zones.map((zone) => [zone.id, zone]));
      const listed = [...new Set(zoneIds)].filter((id) => byId.has(id));
      const rest = zones.map(({ id }) => id).filter((id) => !listed.includes(id));

      for (const [position, id] of [...listed, ...rest].entries()) {
        if (byId.get(id).position !== position) {
          await tx.deliveryZone.update({ where: { id }, data: { position } });
        }
      }
    });
  },

  async update({ tenantId, zoneId, data }) {
    return prisma.$transaction(async (tx) => {
      const { delivers } = await findZone(tx, tenantId, zoneId);
      if (data.shape) {
        await assertFree(tx, tenantId, { shape: data.shape, delivers, exceptId: zoneId });
      }
      return tx.deliveryZone.update({ where: { id: zoneId }, data, select: ZONE_SELECT });
    });
  },

  /**
   * Borrar la última zona de entrega sin una distancia máxima apaga el cobro: prendido, la
   * tienda rechazaría todas las direcciones. Pausarlas todas, en cambio, es no repartir hoy.
   */
  async remove({ tenantId, zoneId }) {
    const pricingEnabled = await prisma.$transaction(async (tx) => {
      await findZone(tx, tenantId, zoneId);
      await tx.deliveryZone.delete({ where: { id: zoneId } });

      if ((await tx.deliveryZone.count({ where: { tenantId, delivers: true } })) === 0) {
        await tx.tenantConfig.updateMany({
          where: { tenantId, deliveryMaxKm: null },
          data: { deliveryPricingEnabled: false },
        });
      }

      const config = await tx.tenantConfig.findUnique({
        where: { tenantId },
        select: { deliveryPricingEnabled: true },
      });
      return config?.deliveryPricingEnabled ?? false;
    });

    await invalidateTenantConfigCache(tenantId);
    return { pricingEnabled };
  },
};
