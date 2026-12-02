import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";
import { CATEGORY_FIELDS } from "./constants.js";

/** Catálogo de arranque de un tenant recién habilitado; el resto lo agrega él. */
export const DEFAULT_CASH_CATEGORIES = [
  { key: "sueldos", label: "Sueldos", applies: "EXPENSE", position: 0 },
  { key: "insumos", label: "Insumos", applies: "EXPENSE", position: 1 },
  { key: "proveedores", label: "Proveedores", applies: "EXPENSE", position: 2 },
  { key: "servicios", label: "Servicios", applies: "EXPENSE", position: 3 },
  { key: "retiro", label: "Retiro de caja", applies: "EXPENSE", position: 4 },
  {
    key: "aporte-cambio",
    label: "Aporte de cambio",
    applies: "INCOME",
    position: 5,
  },
  // El fondo del cajón entra como ingreso etiquetado: así aparece en el resumen
  // por etiqueta en vez de quedar escondido en `openingAmount`.
  { key: "apertura", label: "Apertura", applies: "INCOME", position: 6 },
];

/** Etiquetas RESERVADAS: las escribe el enganche con los cobros, no una persona.
 * Venta y devolución van separadas para que el reporte no muestre un neto donde la
 * devolución desaparece. La diferencia de rendición es la plata que un cadete trajo
 * de más o de menos: puede ir para los dos lados, pero lo normal es que falte. */
export const SYSTEM_CASH_CATEGORIES = [
  { key: "venta", label: "Venta", applies: "INCOME", position: 90 },
  { key: "devolucion", label: "Devolución", applies: "EXPENSE", position: 91 },
  {
    key: "diferencia-rendicion",
    label: "Diferencia de rendición",
    applies: "EXPENSE",
    position: 92,
  },
];

/** Las etiquetas reservadas del tenant, creándolas si faltan. Idempotente y self-healing. */
export async function ensureSystemCategories(tenantId, client = prisma) {
  const rows = [];

  for (const category of SYSTEM_CASH_CATEGORIES) {
    rows.push(
      await client.cashCategory.upsert({
        where: { tenantId_key: { tenantId, key: category.key } },
        create: { tenantId, ...category, isSystem: true },
        // No se toca lo que ya existe: el tenant puede haber renombrado "Venta".
        update: {},
        select: CATEGORY_FIELDS,
      }),
    );
  }

  return new Map(rows.map((row) => [row.key, row]));
}

/** Etiqueta válida: que exista, esté activa y no sea reservada. `applies` no se
 * valida acá — es solo una pista para el picker. */
export async function resolveCategory(tx, { tenantId, categoryId }) {
  const category = await tx.cashCategory.findFirst({
    where: { id: categoryId, tenantId },
    select: CATEGORY_FIELDS,
  });

  if (!category) {
    throw createError("Etiqueta no encontrada", "CASH_CATEGORY_NOT_FOUND", 404);
  }

  if (!category.isActive) {
    throw createError("La etiqueta está desactivada", "CASH_CATEGORY_INACTIVE", 409);
  }

  // Las reservadas significan "cobro de una orden": si se usaran a mano, la
  // cifra de ventas dejaría de tener una orden detrás.
  if (category.isSystem) {
    const error = createError(
      "Esa etiqueta es del sistema: la usan los cobros de las órdenes, no se puede elegir a mano",
      "CASH_CATEGORY_RESERVED",
      400,
    );
    error.details = { etiqueta: category.key };
    throw error;
  }

  return category;
}
