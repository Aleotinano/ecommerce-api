/**
 * Puente entre el dominio de órdenes y `modules/shipping` (que no sabe nada de `Order`,
 * solo de coordenadas, zonas y precio). Vive acá porque las reglas son del checkout:
 * quién está obligado a mandar coordenadas depende de `origin` (STORE/ADMIN/BOT), que es
 * un concepto de orden.
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { prepareQuote } from "../../shipping/lib/quote.js";
import { getZones } from "../../shipping/lib/zones.js";

/**
 * Coordenadas obligatorias SOLO para el pedido del cliente (`origin: STORE`) de
 * un tenant que cobra el envío. El mostrador (`ADMIN`) y el bot
 * (`BOT`) quedan exentos: quien atiende no tiene cómo pedirle ubicación al
 * cliente en el momento, y el envío se carga a mano en la revisión
 * (`modules/orders/use-cases/review.js`).
 *
 * No vive en Zod: `orderCreate` es el schema COMPARTIDO entre `/orders`
 * (mostrador) y `/store/orders`, y Zod no ve el `origin` de la request.
 *
 * @throws {Error} DELIVERY_COORDS_REQUIRED (400)
 */
export function assertDeliveryCoords({ origin, fulfillmentMethod, addressLat, addressLng, config }) {
  if (origin !== "STORE") return;
  if (fulfillmentMethod !== "DELIVERY") return;
  if (!config?.deliveryPricingEnabled) return;
  if (addressLat != null && addressLng != null) return;

  throw createError(
    "Hace falta la ubicación (lat/lng) para calcular el costo de envío",
    "DELIVERY_COORDS_REQUIRED",
    400
  );
}

const NO_DELIVERY = { fee: null, zoneName: null, warning: null };

/**
 * Cuánto sale el envío y en qué zona cayó.
 *
 * El checkout la llama ANTES de la transacción: corta temprano si no se entrega ahí, sin
 * haber tocado stock ni carrito. Lo que devuelve se llama adentro, con el subtotal real, que
 * decide el envío gratis.
 *
 * Fee en `null` sin coordenadas no es un error: es el caso legítimo de mostrador y bot,
 * donde el admin carga el envío a mano en la revisión.
 *
 * Fuera de zona corta el pedido del cliente. El que carga o corrige el local
 * (`blocking: false`) sigue, con el motivo en `warning`: quien atiende puede haber
 * arreglado esa entrega, y pone el precio a mano.
 *
 * @returns {Promise<(itemsTotal: number) => {fee: number|null, zoneName: string|null, warning: object|null}>}
 * @throws {Error} con `blocking`: OUT_OF_DELIVERY_RANGE (400)
 */
export async function prepareDelivery({
  client = prisma,
  tenantId,
  fulfillmentMethod,
  addressLat,
  addressLng,
  config,
  blocking = true,
}) {
  if (fulfillmentMethod !== "DELIVERY") return () => NO_DELIVERY;
  if (!config?.deliveryPricingEnabled) return () => NO_DELIVERY;
  if (addressLat == null || addressLng == null) return () => NO_DELIVERY;

  try {
    const quote = prepareQuote({
      config,
      zones: await getZones(client, tenantId),
      lat: addressLat,
      lng: addressLng,
      explain: !blocking,
    });
    return (itemsTotal) => {
      const { fee, zone } = quote(itemsTotal);
      return { fee, zoneName: zone?.name ?? null, warning: null };
    };
  } catch (err) {
    if (blocking || err.code !== "OUT_OF_DELIVERY_RANGE") throw err;
    const warning = { code: err.code, message: err.message, details: err.details };
    return () => ({ ...NO_DELIVERY, warning });
  }
}
