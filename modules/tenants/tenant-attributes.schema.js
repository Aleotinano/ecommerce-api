import { z } from "zod";

/**
 * HEX de color (#RGB o #RRGGBB) — regla de los atributos type COLOR. Antes vivía
 * hardcodeada sobre la columna `ProductVariant.color`; ahora la aplica el service
 * (modules/tenants/tenant-attributes.service.js) solo a los atributos que el tenant declaró COLOR.
 */
export const HEX_COLOR_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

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
 * La validación semántica (que la key exista en el catálogo del tenant, HEX para
 * type COLOR) es del service — zod no conoce el tenant.
 */
export const variantAttributes = z.record(
  z.string().max(30, "Key de atributo demasiado larga"),
  z
    .string({ invalid_type_error: "El valor del atributo debe ser texto" })
    .trim()
    .min(1, "El valor del atributo no puede estar vacío")
    .max(80, "El valor del atributo es demasiado largo")
);
