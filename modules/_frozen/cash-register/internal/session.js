import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";
import { roundMoney } from "../../../../shared/domain/price.js";
import { isCashRegisterOn } from "../../../../shared/domain/cash-register.js";

/** 404 si el tenant no tiene la caja habilitada: para él el módulo no existe. De la
 * base y no del cache de `TenantConfigModel.get` (TTL 600s): de esto depende un guard. */
export async function assertEnabled(tenantId, client = prisma) {
  const config = await client.tenantConfig.findUnique({
    where: { tenantId },
    select: { cashRegisterEnabled: true },
  });

  if (!isCashRegisterOn(config)) {
    throw createError(
      "El módulo de caja no está habilitado para esta tienda",
      "CASH_REGISTER_DISABLED",
      404,
    );
  }
}

/** El turno abierto del tenant, o null. Sin movimientos: para los guards alcanza. */
export function findOpenSession(tenantId, client = prisma) {
  return client.cashRegisterSession.findFirst({
    where: { tenantId, status: "OPEN" },
  });
}

/** Turno abierto o 409: sin esto un movimiento podría caer fuera de turno y el arqueo nunca cerraría. */
export async function requireOpenSession(tenantId, client = prisma) {
  const session = await findOpenSession(tenantId, client);

  if (!session) {
    throw createError("No hay una caja abierta", "CASH_SESSION_NOT_OPEN", 409);
  }

  return session;
}

/** Rango opcional sobre `createdAt`/`openedAt`, con el patrón de services/stats. */
export function dateRange(from, to) {
  if (!from && !to) return undefined;
  return { ...(from && { gte: from }), ...(to && { lte: to }) };
}

/** Con cuánto abre el turno siguiente: lo que quedó en el cajón al cerrar el
 * anterior. Es el default de la apertura, no una imposición: la persona lo puede
 * corregir al abrir. Ver [[Caja]]. */
export async function carryOverAmount(tenantId, client = prisma) {
  const ultima = await client.cashRegisterSession.findFirst({
    where: { tenantId, status: "CLOSED" },
    orderBy: { closedAt: "desc" },
    select: {
      pettyCashAmount: true,
      countedCashAmount: true,
      expectedCashAmount: true,
    },
  });

  // Caja chica manda: es lo que QUEDÓ en el cajón (lo contado incluye lo retirado).
  return roundMoney(
    Number(
      ultima?.pettyCashAmount ??
        ultima?.countedCashAmount ??
        ultima?.expectedCashAmount ??
        0,
    ),
  );
}

/** Crea la sesión. La abre siempre una persona: no hay apertura automática. */
export function createSession(
  client,
  { tenantId, openingAmount, openedById, now, note, shift },
) {
  return client.cashRegisterSession.create({
    data: {
      tenantId,
      openingAmount: roundMoney(Number(openingAmount)),
      openedById,
      openedAt: now,
      openingNote: note,
      shift,
    },
  });
}

/** El horario de turnos del tenant, CRUDO. Lo normaliza `shiftAt`, que es el único
 * lugar que lo hace: `null` y un Json roto terminan los dos en los defaults. */
export async function getShiftStarts(tenantId, client = prisma) {
  const config = await client.tenantConfig.findUnique({
    where: { tenantId },
    select: { cashShiftStarts: true },
  });

  return config?.cashShiftStarts ?? null;
}
