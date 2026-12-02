import { z } from "zod";

export const createCourier = z.object({
  name: z
    .string({ required_error: "El nombre es requerido" })
    .min(1, "El nombre no puede estar vacío")
    .max(100, "El nombre es demasiado largo")
    .trim(),

  // Se normaliza server-side (ver modules/_frozen/dispatch/couriers.service.js) con la característica
  // del tenant, igual que Order.contactPhone — acá solo se exige que traiga
  // algo con pinta de teléfono.
  phone: z
    .string({ required_error: "El teléfono es requerido" })
    .min(6, "El teléfono es demasiado corto")
    .max(20, "El teléfono es demasiado largo")
    .trim(),

  notes: z
    .string({ invalid_type_error: "Las notas deben ser texto" })
    .max(300, "Las notas son demasiado largas")
    .trim()
    .nullable()
    .optional(),
});

export const updateCourier = z
  .object({
    name: z
      .string({ invalid_type_error: "El nombre debe ser texto" })
      .min(1, "El nombre no puede estar vacío")
      .max(100, "El nombre es demasiado largo")
      .trim()
      .optional(),

    phone: z
      .string({ invalid_type_error: "El teléfono debe ser texto" })
      .min(6, "El teléfono es demasiado corto")
      .max(20, "El teléfono es demasiado largo")
      .trim()
      .optional(),

    isActive: z
      .boolean({ invalid_type_error: "El valor debe ser booleano" })
      .optional(),

    notes: z
      .string({ invalid_type_error: "Las notas deben ser texto" })
      .max(300, "Las notas son demasiado largas")
      .trim()
      .nullable()
      .optional(),
  })
  .strip();

export const courierQuery = z.object({
  isActive: z
    .enum(["true", "false"], { invalid_type_error: "El valor debe ser true o false" })
    .transform((v) => v === "true")
    .optional(),
});

// `nearest` = arranca cerca del local y se va alejando. `farthest` = va derecho
// a la entrega más lejana y vuelve repartiendo, así termina cerca del local y
// listo para la próxima tanda. Las dos son ordenamientos por distancia AL LOCAL,
// no la ruta más corta: eso es el problema del viajante y no lo resuelve nadie
// gratis (ver shared/utils/geo.js `sortByDistanceFrom`).
export const courierRouteQuery = z.object({
  order: z
    .enum(["nearest", "farthest"], { invalid_type_error: "El orden debe ser nearest o farthest" })
    .optional(),
});

// Rendición (POST /couriers/:id/settlements). `orderIds` son las entregas que el
// admin tenía en pantalla al contar: si no son las que la base dice que tocan, el
// service responde 409 SETTLEMENT_OUT_OF_DATE en vez de rendir otra cosa. La nota
// la exige el service solo si hay diferencia.
export const createSettlement = z.object({
  orderIds: z
    .array(z.coerce.number().int().positive("orderIds debe traer ids válidos"), {
      required_error: "orderIds es requerido",
    })
    .min(1, "La rendición tiene que traer al menos una orden"),
  receivedCash: z.coerce
    .number({
      required_error: "receivedCash es requerido",
      invalid_type_error: "receivedCash debe ser un número",
    })
    .min(0, "receivedCash no puede ser negativo"),
  note: z
    .string({ invalid_type_error: "La nota debe ser texto" })
    .trim()
    .max(500, "La nota no puede superar 500 caracteres")
    .nullable()
    .optional(),
});
