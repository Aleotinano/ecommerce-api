import { z } from "zod";
import { PREP_TIME_MAX, PREP_TIME_UNITS } from "../domain/prep-time.js";

// En un multipart llega como texto. No es `coerce` porque convertiría un `null` ("sin
// dato") en 0 ("en el momento").
const numeric = (value) =>
  typeof value === "string" && value.trim() !== "" ? Number(value) : value;

export const prepTimeFields = {
  prepTimeValue: z
    .preprocess(
      numeric,
      z
        .number({ error: () => "El tiempo de producción debe ser un número" })
        .int("El tiempo de producción debe ser un número entero")
        .min(0, "El tiempo de producción no puede ser negativo")
        .max(PREP_TIME_MAX, `El tiempo de producción no puede pasar de ${PREP_TIME_MAX}`)
        .nullable()
    )
    .optional(),
  prepTimeUnit: z
    .enum(PREP_TIME_UNITS, {
      error: () => `La unidad debe ser una de: ${PREP_TIME_UNITS.join(", ")}`,
    })
    .nullable()
    .optional(),
};

/** Los dos campos se cargan o se borran juntos (mismo CHECK que la base). */
export function prepTimeTogether(data, ctx) {
  const { prepTimeValue: value, prepTimeUnit: unit } = data;
  const together =
    (value === undefined) === (unit === undefined) && (value === null) === (unit === null);
  if (together) return;

  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path: [value == null ? "prepTimeValue" : "prepTimeUnit"],
    message: "El tiempo de producción y su unidad se cargan o se borran juntos",
  });
}
