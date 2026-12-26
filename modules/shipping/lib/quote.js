import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { getDeliveryTiers } from "./tiers.js";
import { getActiveZones } from "./zones.js";
import { quoteDelivery } from "./pricing.js";

// No pasa por `TenantConfigModel.get` (que cachea en Redis, tiene TTL de 600s
// y no conoce los escalones): la cotización se lee directo de Prisma, dos queries chicas
// para un endpoint de checkout donde el precio tiene que estar fresco.
const DELIVERY_CONFIG_SELECT = {
  currency: true,
  deliveryPricingEnabled: true,
  deliveryZonesEnabled: true,
  deliveryOriginLat: true,
  deliveryOriginLng: true,
  deliveryDistanceFactor: true,
  deliveryFreeFrom: true,
};

export async function quoteForTenant({ tenantId, lat, lng, itemsTotal = null }) {
  const config = await prisma.tenantConfig.findUnique({
    where: { tenantId },
    select: DELIVERY_CONFIG_SELECT,
  });

  if (!config) {
    throw createError("El tenant no tiene configuración", "TENANT_CONFIG_NOT_FOUND", 404);
  }

  const { deliveryPricingEnabled, deliveryZonesEnabled } = config;
  const [tiers, zones] = await Promise.all([
    deliveryPricingEnabled || deliveryZonesEnabled ? getDeliveryTiers(prisma, tenantId) : [],
    deliveryZonesEnabled ? getActiveZones(prisma, tenantId) : [],
  ]);

  const result = quoteDelivery({ config, tiers, zones, lat, lng, itemsTotal });

  return {
    ...result,
    currency: config.currency ?? "ARS",
    freeFrom: config.deliveryFreeFrom ?? null,
  };
}
