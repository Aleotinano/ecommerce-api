import { z } from "zod";
import { normalizeHex } from "../../shared/domain/color-names.js";

export const normalizeAttributeLabel = (label) => {
  const clean = label.trim().replace(/\s+/g, " ");
  return `${clean.charAt(0).toLocaleUpperCase("es")}${clean.slice(1)}`;
};

export const attributeLabel = z
  .string({ invalid_type_error: "El nombre debe ser texto" })
  .trim()
  .min(1, "El nombre es requerido")
  .max(40, "El nombre es demasiado largo")
  .transform(normalizeAttributeLabel);

export const tenantAttributeParams = z.object({
  tenantId: z.coerce
    .number({ invalid_type_error: "El ID debe ser un número" })
    .int("El ID debe ser un número entero")
    .positive("El ID del tenant es inválido"),
});

// Lista completa del catálogo de atributos del tenant (ropa: color+talle; pastas:
// masa+caja). El orden del array define `position` (orden de display).
export const replaceTenantAttributes = z.object({
  attributes: z
    .array(
      z.object({
        key: z
          .string({ invalid_type_error: "La key debe ser texto" })
          .trim()
          .toLowerCase()
          .regex(
            /^[a-z0-9_-]{1,30}$/,
            "La key debe ser un slug (minúsculas, números, - o _, máx 30)"
          ),
        label: attributeLabel,
        type: z
          .enum(["TEXT", "COLOR"], {
            invalid_type_error: "Tipo de atributo inválido",
          })
          .optional(),
      })
    )
    .max(12, "Máximo 12 atributos por tenant"),
});

/**
 * Shape sintáctico de las `attributes` de una variante: pares key->valor.
 * La validación semántica (que la key exista en el catálogo del tenant) es del service —
 * zod no conoce el tenant.
 */
export const variantAttributes = z.record(
  z.string().max(30, "Key de atributo demasiado larga"),
  z
    .string({ invalid_type_error: "El valor del atributo debe ser texto" })
    .trim()
    .min(1, "El valor del atributo no puede estar vacío")
    .max(80, "El valor del atributo es demasiado largo")
);

export const hexColor = z
  .string({ invalid_type_error: "El tono debe ser texto" })
  .trim()
  .refine((value) => normalizeHex(value) !== null, "El tono debe ser un HEX (ej: #1A2B3C)")
  .transform(normalizeHex);

/** El tono de un color que todavía no está en la lista de su categoría, por key. */
export const variantColors = z.record(z.string().max(30), hexColor);
