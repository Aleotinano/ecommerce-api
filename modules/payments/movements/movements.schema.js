import { z } from "zod";

export const movementQuery = z.object({
  status: z
    .enum(["UNMATCHED", "LINKED", "IGNORED"], {
      errorMap: () => ({ message: "status debe ser UNMATCHED, LINKED o IGNORED" }),
    })
    .optional(),
  from: z.coerce.date({ invalid_type_error: "from debe ser una fecha" }).optional(),
  to: z.coerce.date({ invalid_type_error: "to debe ser una fecha" }).optional(),
  limit: z.coerce
    .number()
    .int()
    .positive()
    .max(100, "El límite máximo es 100")
    .default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const linkMovement = z.object({
  orderId: z.coerce
    .number({ required_error: "orderId es requerido", invalid_type_error: "orderId debe ser un número" })
    .int("orderId debe ser un número entero")
    .positive("orderId inválido"),
});

// `.default({})`: el panel puede ignorar sin nota y mandar el POST sin body, y
// Express deja `req.body` en undefined en ese caso.
export const ignoreMovement = z
  .object({
    note: z
      .string({ invalid_type_error: "La nota debe ser texto" })
      .trim()
      .max(300, "La nota es demasiado larga")
      .nullable()
      .optional(),
  })
  .default({});
