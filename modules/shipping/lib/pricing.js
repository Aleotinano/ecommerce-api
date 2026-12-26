/**
 * Puro: recibe la config y los escalones ya cargados, y decide. Por eso se
 * puede testear sin base, igual que modules/orders/lib/state.js. Quien orquesta
 * la lectura de DB es modules/shipping/lib/quote.js.
 */
import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";
import { MONEY_EPS } from "../../orders/lib/state.js";
import { haversineKm, pointInRing, ringAreaKm2 } from "../../../shared/utils/geo.js";

const DEFAULT_DISTANCE_FACTOR = 1.3;

/**
 * Lectura inversa de `pickDiscountTier` (modules/catalog/discounts/discounts.service.js): ahí se busca el
 * escalón más ALTO que la cantidad todavía cumple; acá, el más BARATO que la
 * distancia todavía alcanza.
 */
export function pickDeliveryTier(tiers, km) {
  const sorted = [...(tiers ?? [])].sort((a, b) => a.maxKm - b.maxKm);
  return sorted.find((tier) => tier.maxKm >= km) ?? null;
}

/**
 * La zona donde cae el punto. Superpuestas, manda la más chica: es la que el comercio
 * dibujó como excepción dentro de otra («cerca del local, más barato»).
 */
export function pickDeliveryZone(zones, { lat, lng }) {
  const ringOf = (zone) => zone.polygon.coordinates[0];
  return (zones ?? [])
    .filter((zone) => pointInRing({ lat, lng }, ringOf(zone)))
    .map((zone) => ({ zone, area: ringAreaKm2(ringOf(zone)) }))
    .reduce((best, one) => (best && best.area <= one.area ? best : one), null)?.zone ?? null;
}

function outOfRange(details) {
  const error = createError(
    "La dirección está fuera de la zona de envío",
    "OUT_OF_DELIVERY_RANGE",
    400
  );
  error.details = { ...details, suggest: "PICKUP" };
  return error;
}

/**
 * Con `deliveryZonesEnabled`, primero se busca la zona (`zones`: solo las activas) y su
 * precio fijo reemplaza al de los escalones; una zona sin precio cobra por distancia.
 *
 * `itemsTotal` en `null` = todavía no se conoce (el pre-chequeo de zona corre
 * sin carrito): solo apaga el corte de `deliveryFreeFrom`, nunca cambia el
 * escalón elegido.
 *
 * @throws {Error} DELIVERY_PRICING_NOT_CONFIGURED (409) si el flag está prendido
 *   pero el tenant no cargó escalones — es config rota, no culpa de quien pide.
 * @throws {Error} OUT_OF_DELIVERY_RANGE (400) si la distancia corregida supera
 *   el último escalón — `error.details` trae `{distanceKm, effectiveKm, maxKm,
 *   suggest: "PICKUP"}`— o si no cae en ninguna zona, con las distancias en null.
 */
export function quoteDelivery({ config, tiers, zones = [], lat, lng, itemsTotal = null }) {
  const byZone = Boolean(config?.deliveryZonesEnabled);

  if (!byZone && !config?.deliveryPricingEnabled) {
    return {
      pricing: "MANUAL",
      distanceKm: null,
      effectiveKm: null,
      tier: null,
      fee: null,
      freeApplied: false,
      zone: null,
    };
  }

  const picked = byZone ? pickDeliveryZone(zones, { lat, lng }) : null;
  if (byZone && !picked) throw outOfRange({ distanceKm: null, effectiveKm: null, maxKm: null });

  const zone = picked && { id: picked.id, name: picked.name };
  const freeApplied =
    itemsTotal != null &&
    config.deliveryFreeFrom != null &&
    itemsTotal + MONEY_EPS >= config.deliveryFreeFrom;

  if (picked && picked.price != null) {
    return {
      pricing: "ZONE",
      distanceKm: null,
      effectiveKm: null,
      tier: null,
      fee: freeApplied ? 0 : roundMoney(picked.price),
      freeApplied,
      zone,
    };
  }

  if (!tiers?.length) {
    throw createError(
      "El tenant tiene el cobro de envío prendido pero no cargó escalones de precio",
      "DELIVERY_PRICING_NOT_CONFIGURED",
      409
    );
  }

  const distanceKm = haversineKm(
    { lat: config.deliveryOriginLat, lng: config.deliveryOriginLng },
    { lat, lng }
  );
  const effectiveKm = roundMoney(
    distanceKm * (config.deliveryDistanceFactor ?? DEFAULT_DISTANCE_FACTOR)
  );

  const tier = pickDeliveryTier(tiers, effectiveKm);
  if (!tier) {
    const maxKm = Math.max(...tiers.map((t) => t.maxKm));
    throw outOfRange({ distanceKm: roundMoney(distanceKm), effectiveKm, maxKm });
  }

  return {
    pricing: zone ? "ZONE" : "TIERS",
    distanceKm: roundMoney(distanceKm),
    effectiveKm,
    tier,
    fee: freeApplied ? 0 : roundMoney(tier.price),
    freeApplied,
    zone,
  };
}
