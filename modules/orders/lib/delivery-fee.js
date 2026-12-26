/**
 * Puente entre el dominio de órdenes y `services/delivery/` (que no sabe nada de
 * `Order`, solo de coordenadas y escalones). Vive acá y no en `services/delivery/`
 * porque las reglas de ACÁ son del checkout: quién está obligado a mandar
 * coordenadas depende de `origin` (STORE/ADMIN/BOT), que es un concepto de orden.
 */
import { createError } from "../../../shared/utils/error.js";
import { getDeliveryTiers } from "../../shipping/lib/tiers.js";
import { getActiveZones } from "../../shipping/lib/zones.js";
import { quoteDelivery } from "../../shipping/lib/pricing.js";

/** Se agrega al select que el caller ya hace (modules/orders/use-cases/create.js),
 * para no pagar un round-trip nuevo. */
export const DELIVERY_CONFIG_SELECT = {
  deliveryPricingEnabled: true,
  deliveryZonesEnabled: true,
  deliveryOriginLat: true,
  deliveryOriginLng: true,
  deliveryDistanceFactor: true,
  deliveryFreeFrom: true,
};

const chargesDelivery = (config) =>
  Boolean(config?.deliveryPricingEnabled || config?.deliveryZonesEnabled);

export async function loadDeliveryRules(client, tenantId, fulfillmentMethod) {
  if (fulfillmentMethod !== "DELIVERY") return { tiers: [], zones: [] };

  const [tiers, zones] = await Promise.all([
    getDeliveryTiers(client, tenantId),
    getActiveZones(client, tenantId),
  ]);
  return { tiers, zones };
}

/**
 * Coordenadas obligatorias SOLO para el pedido del cliente (`origin: STORE`) de
 * un tenant que cobra envío por distancia o por zonas. El mostrador (`ADMIN`) y el bot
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
  if (!chargesDelivery(config)) return;
  if (addressLat != null && addressLng != null) return;

  throw createError(
    "Hace falta la ubicación (lat/lng) para calcular el costo de envío",
    "DELIVERY_COORDS_REQUIRED",
    400
  );
}

const UNQUOTABLE = ["OUT_OF_DELIVERY_RANGE", "DELIVERY_PRICING_NOT_CONFIGURED"];

/**
 * Cuánto sale el envío y en qué zona cayó.
 *
 * Fee en `null` sin coordenadas no es un error: es el caso legítimo de
 * mostrador y bot, donde el admin carga el envío a mano en la revisión.
 *
 * Se llama DOS veces por checkout: antes de la transacción con
 * `itemsTotal: null` (para cortar temprano si la dirección está fuera de zona,
 * sin haber tocado stock ni carrito) y otra vez dentro, ya con el subtotal real
 * de `priceItems` (para el corte de `deliveryFreeFrom`). La elección de escalón
 * no depende de `itemsTotal`, así que si la primera llamada no lanzó, la
 * segunda tampoco lo hace — solo cambia si el fee sale bonificado.
 *
 * Fuera de zona corta el pedido del cliente. El que carga o corrige el local
 * (`blocking: false`) sigue, con el motivo en `warning`: quien atiende puede haber
 * arreglado esa entrega, y pone el precio a mano.
 *
 * @throws {Error} con `blocking`: DELIVERY_PRICING_NOT_CONFIGURED (409) / OUT_OF_DELIVERY_RANGE (400)
 */
export function resolveDelivery({
  fulfillmentMethod,
  addressLat,
  addressLng,
  config,
  rules,
  itemsTotal = null,
  blocking = true,
}) {
  const none = { fee: null, zoneName: null, warning: null };
  if (fulfillmentMethod !== "DELIVERY") return none;
  if (!chargesDelivery(config)) return none;
  if (addressLat == null || addressLng == null) return none;

  try {
    const { fee, zone } = quoteDelivery({
      config,
      ...rules,
      lat: addressLat,
      lng: addressLng,
      itemsTotal,
    });
    return { fee, zoneName: zone?.name ?? null, warning: null };
  } catch (err) {
    if (blocking || !UNQUOTABLE.includes(err.code)) throw err;
    return {
      ...none,
      warning: { code: err.code, message: err.message, details: err.details ?? null },
    };
  }
}
