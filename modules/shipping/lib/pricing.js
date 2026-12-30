/**
 * Puro: recibe la config y las zonas ya cargadas, y decide. Por eso se puede testear sin
 * base, igual que modules/orders/lib/state.js. Quien lee la DB es
 * modules/shipping/lib/quote.js.
 */
import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";
import { MONEY_EPS } from "../../orders/lib/state.js";
import { haversineKm, metersToEdge, pointInShape } from "../../../shared/utils/geo.js";

/**
 * Entre dos zonas vecinas pueden quedar rendijas de uno o dos metros por redondeo: una
 * dirección pegada al borde cuenta como adentro.
 */
export const EDGE_TOLERANCE_M = 10;

/** Qué le falta al comercio para poder cobrar el envío. Vacío = puede. */
export function missingToCharge(config, deliveryZoneCount) {
  const missing = [];
  if (config?.deliveryOriginLat == null || config?.deliveryOriginLng == null) missing.push("ORIGIN");
  if (config?.deliveryBasePrice == null) missing.push("PRICE");
  if (config?.deliveryMaxKm == null && !deliveryZoneCount) missing.push("AREA");
  return missing;
}

/** La zona que contiene el punto o, si no hay, la más cercana dentro de la tolerancia. */
function zoneAt(zones, point) {
  const inside = zones.find((zone) => pointInShape(point, zone.shape));
  if (inside) return inside;

  return (
    zones
      .map((zone) => ({ zone, meters: metersToEdge(point, zone.shape) }))
      .filter(({ meters }) => meters <= EDGE_TOLERANCE_M)
      .sort((a, b) => a.meters - b.meters)[0]?.zone ?? null
  );
}

/** En línea recta, para que valga lo que el comercio ve en el mapa. */
export const kmFromStore = (config, point) =>
  haversineKm({ lat: config.deliveryOriginLat, lng: config.deliveryOriginLng }, point);

/**
 * Si se entrega en el punto, y por qué no. `zones` son todas, también las pausadas: con
 * todas las de entrega pausadas no se reparte, y no es lo mismo que no tener ninguna.
 *
 * @returns {{covered: boolean, reason: string|null, zone: object|null}}
 */
export function locateDelivery({ config, zones, lat, lng }) {
  const point = { lat, lng };
  const outside = (reason, zone = null) => ({ covered: false, reason, zone });

  const blocked = zones.find((z) => !z.delivers && z.isActive && pointInShape(point, z.shape));
  if (blocked) return outside("NO_DELIVERY_ZONE", blocked);

  const { deliveryMaxKm: maxKm } = config;
  if (maxKm != null && kmFromStore(config, point) > maxKm) return outside("MAX_DISTANCE");

  const delivering = zones.filter((z) => z.delivers);
  if (!delivering.length && maxKm != null) return { covered: true, reason: null, zone: null };

  const zone = zoneAt(delivering.filter((z) => z.isActive), point);
  if (zone) return { covered: true, reason: null, zone };

  const paused = delivering.find((z) => !z.isActive && pointInShape(point, z.shape));
  return paused ? outside("PAUSED_ZONE", paused) : outside("OUTSIDE_ZONES");
}

/**
 * @param {boolean} explain  Suma el motivo y la zona. Solo para el comercio: el cliente no
 *   tiene por qué enterarse de cómo llamó a la zona donde no entrega.
 */
export function outOfRangeError({ reason, zone }, { explain = false } = {}) {
  return createError("La dirección está fuera de la zona de envío", "OUT_OF_DELIVERY_RANGE", 400, {
    suggest: "PICKUP",
    ...(explain && { reason, zone: zone && { id: zone.id, name: zone.name } }),
  });
}

/** El extra depende de la dirección y no de la zona: una zona grande tiene partes cerca y lejos. */
export function deliveryFee({ config, zone, km }) {
  const isFar = config.deliveryFarKm != null && km > config.deliveryFarKm;
  const price = zone?.price ?? config.deliveryBasePrice;
  return { fee: roundMoney(price + (isFar ? config.deliveryFarExtra : 0)), isFar };
}

/** `itemsTotal` en `null` = todavía no se conoce: nunca aplica el envío gratis. */
export const isFreeDelivery = (config, itemsTotal) =>
  itemsTotal != null &&
  config.deliveryFreeFrom != null &&
  itemsTotal + MONEY_EPS >= config.deliveryFreeFrom;
