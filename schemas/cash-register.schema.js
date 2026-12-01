import { z } from "zod";

import { dayBoundary } from "../shared/schemas/date.schema.js";
// Módulo PURO (sin DB ni red): importarlo desde un schema no arrastra nada.
import { CASH_SHIFTS } from "../services/cash-register/shifts.js";

// La vía por la que se movió la plata. GATEWAY (MercadoPago) no entra: esa plata
// nunca pasa por el cajón, y hay un CHECK en la base que además lo impide.
const CASH_CHANNELS = ["CASH", "TRANSFER"];
const CATEGORY_APPLIES = ["INCOME", "EXPENSE"];

const money = (label) =>
  z.coerce
    .number({
      required_error: `${label} es requerido`,
      invalid_type_error: `${label} debe ser un número`,
    })
    .finite(`${label} debe ser un número válido`);

const note = z
  .string({ invalid_type_error: "La nota debe ser texto" })
  .max(500, "La nota es demasiado larga")
  .trim()
  .nullable()
  .optional();

export const openCashSession = z.object({
  // Opcional: sin monto, la caja arranca con lo que quedó en el cajón al cerrar el
  // turno anterior (la caja es continua, no arranca de cero cada día). `0` explícito
  // sí arranca vacío — un local que empieza sin cambio en el cajón es un caso real.
  openingAmount: money("El monto de apertura")
    .min(0, "El monto de apertura no puede ser negativo")
    .optional(),

  // Cuál de los tres turnos es. Opcional: sin esto se toma el que corresponde a la
  // hora según el horario del tenant, así que mandarlo es CORREGIR la sugerencia, no
  // un paso obligatorio de la apertura.
  shift: z
    .enum(CASH_SHIFTS, {
      error: () => `El turno debe ser uno de: ${CASH_SHIFTS.join(", ")}`,
    })
    .optional(),

  note,
});

export const closeCashSession = z.object({
  countedCashAmount: money("El efectivo contado").min(
    0,
    "El efectivo contado no puede ser negativo"
  ),
  // La caja grande: lo que se retira del cajón al cerrar. Lo que queda —la caja
  // chica— es lo que le queda propuesto al que abra mañana. Sin este monto no se
  // retira nada y arrastra todo. Que no supere lo contado lo valida el servicio, que
  // es donde están los dos números juntos.
  withdrawnCashAmount: money("El retiro")
    .min(0, "El retiro no puede ser negativo")
    .optional(),
  note,
});

export const createCashMovement = z.object({
  // `type` NO se pide: lo da la etiqueta (`applies`). Un `type` enviado se ignora
  // en silencio — Zod hace strip — para no romper a un front todavía sin migrar.
  channel: z.enum(CASH_CHANNELS, {
    error: () => `La vía debe ser una de: ${CASH_CHANNELS.join(", ")}`,
  }),

  amount: money("El monto").positive("El monto debe ser mayor a 0"),

  // Obligatoria: un egreso sin etiqueta es un egreso que no se puede reportar, y
  // el motivo por el que existe el catálogo es justamente poder contestar "cuánto
  // se fue en insumos". El tenant arranca con las etiquetas por defecto sembradas.
  categoryId: z.coerce
    .number({
      required_error: "La etiqueta es requerida",
      invalid_type_error: "La etiqueta debe ser un ID numérico",
    })
    .int()
    .positive("Etiqueta inválida"),

  // A quién se le pagó / de quién entró. Texto libre a propósito: el repartidor al
  // que se le paga el día no es un usuario del sistema.
  payee: z
    .string({ invalid_type_error: "El destinatario debe ser texto" })
    .max(120, "El destinatario es demasiado largo")
    .trim()
    .nullable()
    .optional(),

  note,
});

const categoryKey = z
  .string({ required_error: "La clave es requerida" })
  .min(2, "La clave es demasiado corta")
  .max(40, "La clave es demasiado larga")
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "La clave debe ser un slug en minúsculas (ej: insumos, aporte-cambio)"
  );

export const createCashCategory = z.object({
  key: categoryKey,
  label: z
    .string({ required_error: "El nombre es requerido" })
    .min(1, "El nombre no puede estar vacío")
    .max(60, "El nombre es demasiado largo")
    .trim(),
  applies: z
    .enum(CATEGORY_APPLIES, {
      error: () => `Debe aplicar a: ${CATEGORY_APPLIES.join(", ")}`,
    })
    .default("EXPENSE"),
  position: z.coerce.number().int().min(0).optional(),
});

// `key` no se puede editar: es el slug estable con el que un reporte guardado se
// refiere a la etiqueta. Para renombrar está `label`.
export const updateCashCategory = z
  .object({
    label: z
      .string({ invalid_type_error: "El nombre debe ser texto" })
      .min(1, "El nombre no puede estar vacío")
      .max(60, "El nombre es demasiado largo")
      .trim()
      .optional(),
    applies: z
      .enum(CATEGORY_APPLIES, {
        error: () => `Debe aplicar a: ${CATEGORY_APPLIES.join(", ")}`,
      })
      .optional(),
    position: z.coerce.number().int().min(0).optional(),
    isActive: z.boolean({ invalid_type_error: "isActive debe ser booleano" }).optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: "No hay cambios para actualizar",
  });

export const cashSessionQuery = z.object({
  from: dayBoundary("start", "desde"),
  to: dayBoundary("end", "hasta"),
  limit: z.coerce.number().int().positive().max(100, "El máximo es 100").default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const cashSummaryQuery = z.object({
  from: dayBoundary("start", "desde"),
  to: dayBoundary("end", "hasta"),
});

export const cashCategoryQuery = z.object({
  includeInactive: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
});
