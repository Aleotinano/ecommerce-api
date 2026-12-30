import { z } from "zod";

import { piecesOf, ringAreaKm2, ringCrossesItself } from "../../shared/utils/geo.js";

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

// Alcanza para una provincia entera con el detalle de los límites del panel (Buenos Aires,
// la más pesada, tiene 9.300), y acota la revisión de cruces, que compara cada lado contra
// todos los demás.
const MAX_ZONE_POINTS = 10000;
const MIN_ZONE_AREA_KM2 = 0.001;

// La paleta la define el panel, con un tono para el tema claro y otro para el oscuro.
const ZONE_COLORS = ["BLUE", "ORANGE", "VIOLET", "GREEN", "PINK", "CYAN"];

const zoneRing = z
  .array(
    z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)], {
      invalid_type_error: "Cada punto es [longitud, latitud]",
    })
  )
  .min(4, "La zona necesita al menos 3 esquinas");

// El primer anillo es el borde; los demás, huecos.
const zonePiece = z.array(zoneRing).min(1, "Falta el borde de la zona");

const zoneShape = z
  .discriminatedUnion(
    "type",
    [
      z.object({ type: z.literal("Polygon"), coordinates: zonePiece }).strict(),
      z.object({ type: z.literal("MultiPolygon"), coordinates: z.array(zonePiece).min(1) }).strict(),
    ],
    { errorMap: () => ({ message: "La forma tiene que ser un Polygon o un MultiPolygon de GeoJSON" }) }
  )
  .superRefine((shape, ctx) => {
    const reject = (message) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    const pieces = piecesOf(shape);
    const rings = pieces.flat();

    if (rings.reduce((total, ring) => total + ring.length, 0) > MAX_ZONE_POINTS) {
      return reject(`La zona no puede tener más de ${MAX_ZONE_POINTS} puntos`);
    }
    for (const ring of rings) {
      // Ya lo rechazó `zoneRing`, pero Zod corre esto igual.
      if (ring.length < 4) return;
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        return reject("La zona tiene que cerrar en el mismo punto donde empieza");
      }
    }
    if (rings.some(ringCrossesItself)) return reject("El borde de la zona se cruza");
    if (pieces.reduce((total, [outer]) => total + ringAreaKm2(outer), 0) < MIN_ZONE_AREA_KM2) {
      return reject("La zona es demasiado chica");
    }
  });

const zoneFields = {
  name: z
    .string({ required_error: "El nombre es requerido", invalid_type_error: "El nombre debe ser texto" })
    .trim()
    .min(1, "El nombre es requerido")
    .max(60, "El nombre puede tener hasta 60 caracteres"),

  price: z
    .number({ invalid_type_error: "El precio debe ser un número" })
    .min(0, "El precio no puede ser negativo")
    .nullable(),

  color: z.enum(ZONE_COLORS, {
    errorMap: () => ({ message: `El color tiene que ser uno de: ${ZONE_COLORS.join(", ")}` }),
  }),

  departments: z
    .array(z.string().regex(/^\d{5}$/, "El departamento va con su código INDEC de 5 dígitos"))
    .max(200, "Son demasiados departamentos para una zona"),

  shape: zoneShape,

  isActive: z.boolean({ invalid_type_error: "isActive debe ser verdadero o falso" }),
};

export const createDeliveryZone = z
  .object({
    ...zoneFields,
    delivers: z.boolean({
      required_error: "Falta decir si en la zona se entrega o no",
      invalid_type_error: "delivers debe ser verdadero o falso",
    }),
    price: zoneFields.price.default(null),
    color: zoneFields.color.nullable().default(null),
    departments: zoneFields.departments.default([]),
    isActive: zoneFields.isActive.default(true),
  })
  .strict()
  .refine((zone) => zone.delivers === (zone.color !== null), {
    path: ["color"],
    message: "Las zonas donde se entrega llevan color; las de «no entregás», no",
  })
  .refine((zone) => zone.delivers || zone.price === null, {
    path: ["price"],
    message: "Las zonas de «no entregás» no llevan precio",
  });

// `delivers` no se cambia: pasar de una lista a la otra es crear la zona de nuevo.
export const updateDeliveryZone = z
  .object(zoneFields)
  .partial()
  .strict()
  .refine((data) => Object.keys(data).length > 0, { message: "No hay cambios para actualizar" });

export const reorderDeliveryZones = z
  .object({
    zoneIds: z
      .array(z.number().int().positive(), {
        errorMap: () => ({ message: "zoneIds tiene que ser la lista de IDs, en orden" }),
      })
      .min(1, "Falta el orden de las zonas")
      .max(500, "Son demasiadas zonas"),
  })
  .strict();

export const deliveryZoneParams = z.object({
  zoneId: z.coerce
    .number({ invalid_type_error: "El ID debe ser un número" })
    .int("El ID debe ser un número entero")
    .positive("El ID de la zona es inválido"),
});
