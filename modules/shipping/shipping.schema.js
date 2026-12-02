import { z } from "zod";

const deliveryTier = z.object({
  maxKm: z.coerce
    .number({
      required_error: "La distancia máxima es requerida",
      invalid_type_error: "La distancia máxima debe ser un número",
    })
    .positive("La distancia máxima debe ser mayor a 0"),

  price: z.coerce
    .number({
      required_error: "El precio es requerido",
      invalid_type_error: "El precio debe ser un número",
    })
    .min(0, "El precio no puede ser negativo"),
});

// Mismas cotas que fulfillmentFields.addressLat/Lng en modules/orders/orders.schema.js.
const coords = {
  lat: z.coerce
    .number({ required_error: "La latitud es requerida", invalid_type_error: "La latitud debe ser un número" })
    .min(-90)
    .max(90),

  lng: z.coerce
    .number({ required_error: "La longitud es requerida", invalid_type_error: "La longitud debe ser un número" })
    .min(-180)
    .max(180),
};

// En el mostrador y la revisión todavía no hay una orden de la que leer el
// subtotal, así que lo puede mandar el admin a mano.
export const deliveryQuote = z.object({
  ...coords,
  itemsTotal: z.coerce
    .number({ invalid_type_error: "El subtotal debe ser un número" })
    .min(0)
    .optional(),
});

// Cotización pública del storefront: el subtotal se lee SIEMPRE del carrito
// server-side (modules/shipping/store-shipping.controller.js), nunca del body — mismo criterio
// que `rejectExplicitItems` en modules/orders/store-orders.routes.js: un campo que el cliente
// no puede fijar se RECHAZA, no se ignora en silencio.
export const storeDeliveryQuote = z.object(coords).strict();

// Reemplazo del set completo de escalones (PUT /delivery/tiers). No hay
// alta/baja por escalón individual: la invariante (maxKm y price crecientes,
// sin duplicados) es del conjunto, no de la fila — ver
// modules/shipping/lib/tiers.js `validateTiers`.
export const replaceDeliveryTiers = z.object({
  tiers: z.array(deliveryTier),
});
