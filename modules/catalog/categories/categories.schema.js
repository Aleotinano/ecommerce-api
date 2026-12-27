import { z } from "zod";
import { attributeLabel, hexColor } from "../../tenants/tenant-attributes.schema.js";
import { PRODUCT_TYPES } from "../products/products.schema.js";

const categoryType = z.enum(PRODUCT_TYPES, {
  invalid_type_error: "Tipo de categoría inválido",
});

export const createCategory = z.object({
  name: z
    .string({ required_error: "El nombre es requerido" })
    .min(1, "El nombre no puede estar vacío")
    .max(50, "El nombre es demasiado largo")
    .trim(),

  description: z
    .string({ invalid_type_error: "La descripción debe ser texto" })
    .max(400, "La descripción es demasiado larga")
    .trim()
    .optional(),

  icon: z
    .string({ invalid_type_error: "El icono debe ser texto" })
    .min(1, "El icono no puede estar vacío")
    .nullable()
    .optional(),

  imageUrl: z
    .string({ invalid_type_error: "La imagen debe ser texto" })
    .url("La URL de la imagen no es válida")
    .nullable()
    .optional(),

  isActive: z
    .boolean({ invalid_type_error: "El valor debe ser booleano" })
    .optional(),

  // Ausente = PRODUCTO, lo que eran todas las categorías antes de existir el campo.
  type: categoryType.optional(),

  parentId: z.coerce
    .number({ invalid_type_error: "El ID debe ser un número" })
    .int("El ID debe ser un número entero")
    .positive("El ID de la categoría padre es inválido")
    .nullable()
    .optional(),
});

export const updateCategory = z
  .object({
    name: z
      .string({ invalid_type_error: "El nombre debe ser texto" })
      .min(1, "El nombre no puede estar vacío")
      .max(50, "El nombre es demasiado largo")
      .trim()
      .optional(),

    description: z
      .string({ invalid_type_error: "La descripción debe ser texto" })
      .max(400, "La descripción es demasiado larga")
      .trim()
      .optional(),

    icon: z
      .string({ invalid_type_error: "El icono debe ser texto" })
      .min(1, "El icono no puede estar vacío")
      .nullable()
      .optional(),

    imageUrl: z
      .string({ invalid_type_error: "La imagen debe ser texto" })
      .url("La URL de la imagen no es válida")
      .nullable()
      .optional(),

    isActive: z
      .boolean({ invalid_type_error: "El valor debe ser booleano" })
      .optional(),

    type: categoryType.optional(),

    parentId: z.coerce
      .number({ invalid_type_error: "El ID debe ser un número" })
      .int("El ID debe ser un número entero")
      .positive("El ID de la categoría padre es inválido")
      .nullable()
      .optional(),
  })
  // Sin `.refine` de "al menos un campo": el caso vacío (ni body ni imagen) ya lo
  // corta `requireBodyOrImage` en la ruta, y ese refine rechazaba los updates que
  // mandan SOLO una imagen (que viaja en req.files, no en req.body).
  .strip();

export const categoryQuery = z.object({
  type: categoryType.optional(),
});

const attributeKey = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_-]{1,30}$/, "Key de atributo inválida");

const attributeValue = z
  .string({ invalid_type_error: "El valor debe ser texto" })
  .trim()
  .min(1, "El valor no puede estar vacío")
  .max(80, "El valor es demasiado largo")
  .transform((value) => value.replace(/\s+/g, " "));

const newValue = z.union([
  attributeValue.transform((value) => ({ value })),
  z.object({ value: attributeValue, color: hexColor.optional() }),
]);

const MAX_VALUES = 100;

export const setCategoryAttributes = z.object({
  attributeKeys: z
    .array(attributeKey)
    .max(12, "Máximo 12 atributos por categoría"),
  newAttributes: z
    .array(
      z.object({
        label: attributeLabel,
        type: z.enum(["TEXT", "COLOR"], { invalid_type_error: "Tipo de atributo inválido" }).optional(),
        values: z.array(newValue).max(MAX_VALUES, `Máximo ${MAX_VALUES} valores`).optional(),
      })
    )
    .max(12, "Máximo 12 atributos nuevos")
    .optional(),
  // Nombre y orden son del comercio, no de la categoría: viajan acá para guardarse en la
  // misma transacción que la ficha.
  labels: z.array(z.object({ key: attributeKey, label: attributeLabel })).max(12).optional(),
  attributeOrder: z.array(attributeKey).max(12).optional(),
  // Lista completa y ordenada de cada atributo propio. `from` es el valor anterior; sin
  // `from` es uno nuevo. `color` es el tono de un valor de color.
  attributeValues: z
    .array(
      z.object({
        key: attributeKey,
        values: z
          .array(
            z.object({
              value: attributeValue,
              from: z.string().max(80).optional(),
              color: hexColor.optional(),
            })
          )
          .max(MAX_VALUES, `Máximo ${MAX_VALUES} valores`),
      })
    )
    .max(12)
    .optional(),
  confirmHide: z.boolean().optional(),
});
