import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";
import { CATEGORY_FIELDS } from "../internal/constants.js";
import {
  DEFAULT_CASH_CATEGORIES,
  SYSTEM_CASH_CATEGORIES,
  ensureSystemCategories,
} from "../internal/categories.js";
import { assertEnabled } from "../internal/session.js";

export async function listCategories({ tenantId, includeInactive = false }) {
  await assertEnabled(tenantId);

  return prisma.cashCategory.findMany({
    where: { tenantId, ...(includeInactive ? {} : { isActive: true }) },
    orderBy: [{ position: "asc" }, { id: "asc" }],
    select: CATEGORY_FIELDS,
  });
}

/** `key` es el slug estable y no se puede cambiar después: es lo que un reporte usa para referirse a la etiqueta. */
export async function createCategory({ tenantId, key, label, applies = "EXPENSE", position = 0 }) {
  await assertEnabled(tenantId);

  // Las claves reservadas ya son del sistema; otra "venta" con otra dirección haría ambiguo el reporte.
  if (SYSTEM_CASH_CATEGORIES.some((category) => category.key === key)) {
    const error = createError(`"${key}" es una etiqueta reservada del sistema`, "CASH_CATEGORY_RESERVED", 400);
    error.details = { reservadas: SYSTEM_CASH_CATEGORIES.map((c) => c.key) };
    throw error;
  }

  try {
    return await prisma.cashCategory.create({
      data: { tenantId, key, label, applies, position },
      select: CATEGORY_FIELDS,
    });
  } catch (error) {
    if (error.code === "P2002") {
      throw createError("Ya existe una etiqueta con esa clave", "CASH_CATEGORY_DUPLICATE", 409);
    }
    throw error;
  }
}

export async function updateCategory({ tenantId, id, label, applies, position, isActive }) {
  await assertEnabled(tenantId);

  const category = await prisma.cashCategory.findFirst({
    where: { id, tenantId },
    select: { id: true, key: true, isSystem: true },
  });

  if (!category) {
    throw createError("Etiqueta no encontrada", "CASH_CATEGORY_NOT_FOUND", 404);
  }

  // De una reservada solo se puede cambiar el nombre: desactivarla o darle
  // vuelta la dirección rompería el próximo cobro de una orden.
  if (category.isSystem && (applies !== undefined || isActive !== undefined)) {
    const error = createError("De una etiqueta del sistema solo se puede cambiar el nombre", "CASH_CATEGORY_RESERVED", 400);
    error.details = { etiqueta: category.key, editable: ["label", "position"] };
    throw error;
  }

  return prisma.cashCategory.update({
    where: { id },
    data: {
      ...(label !== undefined && { label }),
      ...(applies !== undefined && { applies }),
      ...(position !== undefined && { position }),
      ...(isActive !== undefined && { isActive }),
    },
    select: CATEGORY_FIELDS,
  });
}

/** Borra una etiqueta que nunca se usó; con movimientos, 409 (la salida es desactivarla). */
export async function deleteCategory({ tenantId, id }) {
  await assertEnabled(tenantId);

  const category = await prisma.cashCategory.findFirst({
    where: { id, tenantId },
    select: { id: true, key: true, isSystem: true },
  });

  if (!category) {
    throw createError("Etiqueta no encontrada", "CASH_CATEGORY_NOT_FOUND", 404);
  }

  if (category.isSystem) {
    const error = createError("Las etiquetas del sistema no se borran", "CASH_CATEGORY_RESERVED", 400);
    error.details = { etiqueta: category.key };
    throw error;
  }

  const usos = await prisma.cashMovement.count({ where: { categoryId: id } });

  if (usos > 0) {
    const error = createError("La etiqueta tiene movimientos registrados: desactivala en vez de borrarla", "CASH_CATEGORY_IN_USE", 409);
    error.details = { movimientos: usos };
    throw error;
  }

  await prisma.cashCategory.delete({ where: { id } });

  return { id };
}

/** Siembra el catálogo de arranque si el tenant no tiene ninguna etiqueta propia. Idempotente. */
export async function ensureDefaultCategories({ tenantId }) {
  // Las reservadas van siempre: no son parte del kit de arranque que el tenant toca.
  await ensureSystemCategories(tenantId);

  const existentes = await prisma.cashCategory.count({
    where: { tenantId, isSystem: false },
  });

  if (existentes > 0) return { created: 0, existing: existentes };

  const { count } = await prisma.cashCategory.createMany({
    data: DEFAULT_CASH_CATEGORIES.map((c) => ({ ...c, tenantId })),
  });

  return { created: count, existing: 0 };
}
