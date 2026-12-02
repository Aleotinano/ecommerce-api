/**
 * Puente entre el dominio de órdenes y `services/delivery/` (que no sabe nada de
 * `Order`, solo de coordenadas y escalones). Vive acá y no en `services/delivery/`
 * porque las reglas de ACÁ son del checkout: quién está obligado a mandar
 * coordenadas depende de `origin` (STORE/ADMIN/BOT), que es un concepto de orden.
 */
import { createError } from "../../../shared/error.js";
import { getDeliveryTiers } from "../../../services/delivery/tiers.js";
import { quoteDelivery } from "../../../services/delivery/pricing.js";

/** Se agrega al select que el caller ya hace (modules/orders/use-cases/create.js),
 * para no pagar un round-trip nuevo. */
export const DELIVERY_CONFIG_SELECT = {
  deliveryPricingEnabled: true,
  deliveryOriginLat: true,
  deliveryOriginLng: true,
  deliveryDistanceFactor: true,
  deliveryFreeFrom: true,
};

export async function loadDeliveryTiers(client, tenantId, fulfillmentMethod) {
  return fulfillmentMethod === "DELIVERY" ? getDeliveryTiers(client, tenantId) : [];
}

/**
 * Coordenadas obligatorias SOLO para el pedido del cliente (`origin: STORE`) de
 * un tenant que cobra envío por distancia. El mostrador (`ADMIN`) y el bot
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

/**
 * Devolver `null` sin coordenadas no es un error: es el caso legítimo de
 * mostrador y bot, donde el admin carga el envío a mano en la revisión.
 *
 * Se llama DOS veces por checkout: antes de la transacción con
 * `itemsTotal: null` (para cortar temprano si la dirección está fuera de zona,
 * sin haber tocado stock ni carrito) y otra vez dentro, ya con el subtotal real
 * de `priceItems` (para el corte de `deliveryFreeFrom`). La elección de escalón
 * no depende de `itemsTotal`, así que si la primera llamada no lanzó, la
 * segunda tampoco lo hace — solo cambia si el fee sale bonificado.
 *
 * @throws {Error} DELIVERY_PRICING_NOT_CONFIGURED (409) / OUT_OF_DELIVERY_RANGE (400)
 */
export function resolveDeliveryFee({ fulfillmentMethod, addressLat, addressLng, config, tiers, itemsTotal = null }) {
  if (fulfillmentMethod !== "DELIVERY") return null;
  if (!config?.deliveryPricingEnabled) return null;
  if (addressLat == null || addressLng == null) return null;

  const { fee } = quoteDelivery({ config, tiers, lat: addressLat, lng: addressLng, itemsTotal });
  return fee;
}
