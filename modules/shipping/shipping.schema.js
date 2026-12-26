import { z } from "zod";

import { ringAreaKm2, ringCrossesItself } from "../../shared/utils/geo.js";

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

// Alcanza para el límite de un departamento con todo su detalle, y acota la revisión
// de cruces, que compara cada lado contra todos los demás.
const MAX_ZONE_POINTS = 2000;
const MIN_ZONE_AREA_KM2 = 0.001;

const zoneRing = z
  .array(
    z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)], {
      invalid_type_error: "Cada punto es [longitud, latitud]",
    })
  )
  .min(4, "La zona necesita al menos 3 esquinas")
  .max(MAX_ZONE_POINTS + 1, `La zona no puede tener más de ${MAX_ZONE_POINTS} puntos`)
  .superRefine((ring, ctx) => {
    const reject = (message) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    const first = ring[0];
    const last = ring[ring.length - 1];

    if (first[0] !== last[0] || first[1] !== last[1]) {
      return reject("La zona tiene que cerrar en el mismo punto donde empieza");
    }
    if (ringCrossesItself(ring)) return reject("El borde de la zona se cruza");
    if (ringAreaKm2(ring) < MIN_ZONE_AREA_KM2) return reject("La zona es demasiado chica");
  });

const zoneFields = {
  name: z
    .string({ required_error: "El nombre es requerido", invalid_type_error: "El nombre debe ser texto" })
    .trim()
    .min(1, "El nombre es requerido")
    .max(30, "El nombre puede tener hasta 30 caracteres"),

  // Un solo anillo: una zona con un hueco adentro se resuelve con otra más chica.
  polygon: z
    .object({ type: z.literal("Polygon"), coordinates: z.tuple([zoneRing]) }, {
      required_error: "Falta dibujar la zona",
    })
    .strict(),

  // null = por distancia. Sin `coerce`: convertiría ese null en 0, que es envío gratis.
  price: z
    .number({
      required_error: "El precio es requerido",
      invalid_type_error: "El precio debe ser un número",
    })
    .min(0, "El precio no puede ser negativo")
    .nullable(),

  isActive: z.boolean({ invalid_type_error: "isActive debe ser verdadero o falso" }),
};

export const createDeliveryZone = z
  .object({ ...zoneFields, isActive: zoneFields.isActive.default(true) })
  .strict();

export const updateDeliveryZone = z
  .object(zoneFields)
  .partial()
  .strict()
  .refine((data) => Object.keys(data).length > 0, { message: "No hay cambios para actualizar" });

export const deliveryZoneParams = z.object({
  zoneId: z.coerce
    .number({ invalid_type_error: "El ID debe ser un número" })
    .int("El ID debe ser un número entero")
    .positive("El ID de la zona es inválido"),
});
