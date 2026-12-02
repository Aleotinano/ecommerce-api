import prisma from "../../../../shared/infra/prisma.js";
import { roundMoney } from "../../../../shared/domain/price.js";
import { CASH_MOVEMENT_SIGN } from "../math.js";
import { CATEGORY_FIELDS, MOVEMENT_INCLUDE } from "../internal/constants.js";
import { resolveCategory } from "../internal/categories.js";
import { decorateMovements } from "../internal/names.js";
import { assertEnabled, dateRange, requireOpenSession } from "../internal/session.js";

/** Movimiento manual: lo que no viene de una orden. Cae SIEMPRE en el turno abierto
 * al crearse — no se puede backdatear a un turno ya arqueado. */
export async function addMovement({
  tenantId,
  channel,
  amount,
  categoryId,
  payee = null,
  note = null,
  createdById = null,
}) {
  await assertEnabled(tenantId);

  const movement = await prisma.$transaction(async (tx) => {
    const session = await requireOpenSession(tenantId, tx);
    const category = await resolveCategory(tx, { tenantId, categoryId });

    // Los dos enums comparten valores a propósito: un ORDER_* por esta puerta
    // ya es imposible por construcción, no por un chequeo.
    const type = category.applies;

    return tx.cashMovement.create({
      data: {
        tenantId,
        sessionId: session.id,
        type,
        channel,
        amount: roundMoney(Number(amount)),
        categoryId: category.id,
        payee,
        note,
        createdById,
      },
      ...MOVEMENT_INCLUDE,
    });
  });

  // Fuera de la transacción: es una lectura de nombre para la respuesta, no
  // parte de la escritura.
  const [decorated] = await decorateMovements([movement]);
  return decorated;
}

/** Totales por etiqueta y tipo en un rango, cruzando turnos. `groupBy` y no traer
 * los movimientos, porque esto crece con el tiempo. */
export async function getSummary({ tenantId, from, to }) {
  await assertEnabled(tenantId);

  const range = dateRange(from, to);
  const where = { tenantId, ...(range && { createdAt: range }) };

  const [porTipo, porEtiqueta, categorias] = await Promise.all([
    prisma.cashMovement.groupBy({
      by: ["type", "channel"],
      where,
      _sum: { amount: true },
      _count: { _all: true },
    }),
    prisma.cashMovement.groupBy({
      by: ["categoryId", "type"],
      where: { ...where, NOT: { categoryId: null } },
      _sum: { amount: true },
      _count: { _all: true },
    }),
    prisma.cashCategory.findMany({
      where: { tenantId },
      select: CATEGORY_FIELDS,
    }),
  ]);

  const byType = {};
  const byChannel = { CASH: 0, TRANSFER: 0 };

  for (const row of porTipo) {
    const signed = roundMoney(CASH_MOVEMENT_SIGN[row.type] * (row._sum.amount ?? 0));
    byType[row.type] = roundMoney((byType[row.type] ?? 0) + signed);
    byChannel[row.channel] = roundMoney((byChannel[row.channel] ?? 0) + signed);
  }

  const labels = new Map(categorias.map((c) => [c.id, c]));
  const byCategory = {};

  for (const row of porEtiqueta) {
    const category = labels.get(row.categoryId);
    const key = category?.key ?? String(row.categoryId);
    const signed = roundMoney(CASH_MOVEMENT_SIGN[row.type] * (row._sum.amount ?? 0));
    const bucket = byCategory[key] ?? {
      categoryId: row.categoryId,
      label: category?.label ?? null,
      total: 0,
      count: 0,
    };

    bucket.total = roundMoney(bucket.total + signed);
    bucket.count += row._count._all;
    byCategory[key] = bucket;
  }

  return {
    from: from ?? null,
    to: to ?? null,
    byType,
    byChannel,
    byCategory,
  };
}
