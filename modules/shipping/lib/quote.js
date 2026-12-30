import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import {
  deliveryFee,
  isFreeDelivery,
  kmFromStore,
  locateDelivery,
  missingToCharge,
  outOfRangeError,
} from "./pricing.js";
import { getZones } from "./zones.js";

export const DELIVERY_CONFIG_SELECT = {
  deliveryPricingEnabled: true,
  deliveryOriginLat: true,
  deliveryOriginLng: true,
  deliveryBasePrice: true,
  deliveryFarKm: true,
  deliveryFarExtra: true,
  deliveryMaxKm: true,
  deliveryFreeFrom: true,
};

/**
 * Ubica la dirección y devuelve la función que pone el precio: el checkout corta temprano si
 * no se llega, y recién conoce el subtotal dentro de la transacción.
 *
 * @throws {Error} OUT_OF_DELIVERY_RANGE (400) si no se entrega en ese punto.
 */
export function prepareQuote({ config, zones, lat, lng, explain }) {
  const place = locateDelivery({ config, zones, lat, lng });
  if (!place.covered) throw outOfRangeError(place, { explain });

  const km = kmFromStore(config, { lat, lng });
  const { fee, isFar } = deliveryFee({ config, zone: place.zone, km });

  return (itemsTotal) => {
    const freeApplied = isFreeDelivery(config, itemsTotal);
    return {
      pricing: "FIXED",
      fee: freeApplied ? 0 : fee,
      freeApplied,
      farApplied: isFar && !freeApplied,
      distanceKm: Math.round(km * 10) / 10,
      zone: place.zone && { id: place.zone.id, name: place.zone.name },
    };
  };
}

const manualQuote = {
  pricing: "MANUAL",
  fee: null,
  freeApplied: false,
  farApplied: false,
  distanceKm: null,
  zone: null,
};

/**
 * @param {boolean} forMerchant  La cotización del panel: explica por qué no se llega y anda
 *   con el cobro apagado, para probar antes de prenderlo.
 */
export async function quoteForTenant({ tenantId, lat, lng, itemsTotal = null, forMerchant = false }) {
  // Directo de Prisma y no de `TenantConfigModel.get`, que cachea: acá el precio tiene
  // que estar fresco.
  const [config, zones] = await Promise.all([
    prisma.tenantConfig.findUnique({
      where: { tenantId },
      select: { currency: true, ...DELIVERY_CONFIG_SELECT },
    }),
    getZones(prisma, tenantId),
  ]);

  if (!config) {
    throw createError("El tenant no tiene configuración", "TENANT_CONFIG_NOT_FOUND", 404);
  }

  const enabled = config.deliveryPricingEnabled;
  const canQuote =
    enabled ||
    (forMerchant && !missingToCharge(config, zones.filter((z) => z.delivers).length).length);

  const result = canQuote
    ? prepareQuote({ config, zones, lat, lng, explain: forMerchant })(itemsTotal)
    : manualQuote;

  return {
    ...result,
    ...(forMerchant && { enabled }),
    currency: config.currency ?? "ARS",
    freeFrom: config.deliveryFreeFrom ?? null,
  };
}
