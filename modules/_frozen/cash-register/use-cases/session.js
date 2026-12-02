import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";
import { roundMoney } from "../../../../shared/domain/price.js";
import { archiveTerminalOrders, summarizeArchivable } from "../../../orders/lib/archive.js";
import {
  buildArqueo,
  hoursOpen,
  isExpectedNegative,
  isStaleSession,
  summarizeMovements,
} from "../math.js";
import { shiftAt } from "../shifts.js";
import { MOVEMENT_INCLUDE, SESSION_ORDER_SELECT } from "../internal/constants.js";
import { decorateMovements } from "../internal/names.js";
import {
  assertEnabled,
  carryOverAmount,
  createSession,
  dateRange,
  findOpenSession,
  getShiftStarts,
  requireOpenSession,
} from "../internal/session.js";

/**
 * El turno abierto con sus movimientos y los totales EN VIVO. `null` sin turno
 * abierto — es un estado normal que el panel pinta con el botón de abrir, no un error.
 */
export async function getCurrent({ tenantId }) {
  await assertEnabled(tenantId);

  // Lo último arriba: el panel del turno abierto se mira para ver el movimiento
  // recién cargado, no el primero del día. La planilla del cierre sigue cronológica.
  const session = await prisma.cashRegisterSession.findFirst({
    where: { tenantId, status: "OPEN" },
    include: {
      movements: { ...MOVEMENT_INCLUDE, orderBy: { createdAt: "desc" } },
    },
  });

  if (!session) return null;

  const [orders, ordersToClose, movements] = await Promise.all([
    prisma.order.findMany({
      where: { tenantId, cashSessionId: session.id },
      select: SESSION_ORDER_SELECT,
      orderBy: { createdAt: "desc" },
    }),
    summarizeArchivable(prisma, { tenantId }),
    decorateMovements(session.movements),
  ]);

  return {
    ...session,
    movements,
    // Nadie cierra la caja por vos: si quedó abierta de ayer, el panel lo avisa.
    abiertaHaceHoras: hoursOpen(session.openedAt),
    olvidada: isStaleSession(session),
    orders,
    ordersToClose,
    totals: buildArqueo({ openingAmount: session.openingAmount, movements }),
  };
}

/**
 * Qué turno le toca a la hora actual, según el horario del tenant. Es lo que el
 * panel deja preseleccionado en el formulario de apertura — por eso viaja también
 * (sobre todo) cuando NO hay caja abierta, que es cuando ese formulario se pinta.
 *
 * Una sugerencia, no una regla: quien abre puede elegir otro turno.
 */
export async function getShiftSuggestion({ tenantId, now = new Date() }) {
  return shiftAt(now, await getShiftStarts(tenantId));
}

/** Abre el turno. Sin `openingAmount` toma lo que quedó en el cajón al cerrar el
 * anterior (`0` explícito arranca vacío) y sin `shift` toma el que corresponde a la
 * hora. El 409 sale de dos lugares: el `findFirst` y el índice único, por la carrera
 * de dos personas abriendo a la vez. */
export async function open({
  tenantId,
  openingAmount,
  shift = null,
  note = null,
  openedById,
}) {
  await assertEnabled(tenantId);

  const abierta = await findOpenSession(tenantId);

  if (abierta) {
    const error = createError("Ya hay una caja abierta", "CASH_SESSION_ALREADY_OPEN", 409);
    error.details = { sessionId: abierta.id, openedAt: abierta.openedAt };
    throw error;
  }

  const now = new Date();

  try {
    return await createSession(prisma, {
      tenantId,
      openingAmount: openingAmount ?? (await carryOverAmount(tenantId)),
      // El turno que manda el panel gana sobre el horario: el que abre sabe mejor
      // que el reloj si está arrancando el vespertino una hora antes.
      shift: shift ?? shiftAt(now, await getShiftStarts(tenantId)),
      openedById,
      now,
      note,
    });
  } catch (error) {
    if (error.code === "P2002") {
      throw createError("Ya hay una caja abierta", "CASH_SESSION_ALREADY_OPEN", 409);
    }
    throw error;
  }
}

/** Cierra con lo contado y firma el arqueo como SNAPSHOT. Archiva las órdenes
 * terminales y deja la caja CERRADA: la próxima la abre una persona. Ver [[Caja]]. */
export async function close({
  tenantId,
  countedCashAmount,
  withdrawnCashAmount = 0,
  note = null,
  closedById,
}) {
  await assertEnabled(tenantId);

  // No se puede retirar más de lo que se contó. Va antes de la transacción: es
  // aritmética sobre el request, no depende de la base.
  const retirado = roundMoney(Number(withdrawnCashAmount ?? 0));
  if (retirado > roundMoney(Number(countedCashAmount))) {
    const error = createError("No podés retirar más de lo que contaste", "CASH_WITHDRAWAL_EXCEEDS_COUNT", 409);
    error.details = { countedCashAmount, withdrawnCashAmount: retirado };
    throw error;
  }

  return prisma.$transaction(async (tx) => {
    const session = await requireOpenSession(tenantId, tx);

    const movements = await tx.cashMovement.findMany({
      where: { sessionId: session.id },
      ...MOVEMENT_INCLUDE,
    });

    const arqueo = buildArqueo({
      openingAmount: session.openingAmount,
      movements,
      countedCashAmount,
    });

    const closedAt = new Date();
    const pettyCashAmount = roundMoney(arqueo.countedCashAmount - retirado);

    const closed = await tx.cashRegisterSession.update({
      where: { id: session.id },
      data: {
        status: "CLOSED",
        closedById,
        closedAt,
        closingNote: note,
        countedCashAmount: arqueo.countedCashAmount,
        withdrawnCashAmount: retirado,
        pettyCashAmount,
        expectedCashAmount: arqueo.expectedCashAmount,
        cashDifference: arqueo.cashDifference,
        transferTotal: arqueo.transferTotal,
      },
    });

    // Adentro de la transacción: si el archivado falla, el turno no puede quedar
    // cerrado con las órdenes de ese turno todavía dando vueltas en el tablero.
    const archivedOrders = await archiveTerminalOrders(tx, {
      tenantId,
      sessionId: session.id,
      actorId: closedById,
      at: closedAt,
    });

    return {
      ...closed,
      totals: arqueo,
      summary: movementAxes(movements),
      archivedOrders,
    };
  });
}

/** Historial de turnos, más nuevos primero, con la cantidad de movimientos. */
export async function getAll({ tenantId, from, to, limit = 20, offset = 0 }) {
  await assertEnabled(tenantId);

  const where = {
    tenantId,
    ...(dateRange(from, to) && { openedAt: dateRange(from, to) }),
  };

  const [sessions, total] = await Promise.all([
    prisma.cashRegisterSession.findMany({
      where,
      orderBy: { openedAt: "desc" },
      take: limit,
      skip: offset,
      include: { _count: { select: { movements: true } } },
    }),
    prisma.cashRegisterSession.count({ where }),
  ]);

  return { sessions, total, limit, offset };
}

/**
 * Los ejes del resumen: por tipo y por etiqueta. Los netos NO van acá aunque
 * `summarizeMovements` los devuelva: ya viajan en `totals`, y en un turno cerrado
 * `totals` los saca del arqueo FIRMADO. Exponer las dos versiones del mismo número
 * es pedir que algún día muestren cosas distintas — que es justo lo que el snapshot
 * existe para evitar.
 */
function movementAxes(movements) {
  const { byType, byCategory, count } = summarizeMovements(movements);
  return { byType, byCategory, count };
}

/**
 * El arqueo de un turno CERRADO, leído del snapshot y sin recalcular nada. `cashNet`
 * se DERIVA (`esperado − apertura`) en vez de guardarse: es exactamente lo que se
 * movió en efectivo, y calcularlo de los movimientos de hoy desharía el snapshot.
 */
function snapshotTotals(session) {
  const cashNet = roundMoney(
    Number(session.expectedCashAmount ?? 0) - Number(session.openingAmount ?? 0),
  );
  const transferTotal = Number(session.transferTotal ?? 0);

  return {
    cashNet,
    transferTotal,
    movedTotal: roundMoney(cashNet + transferTotal),

    expectedCashAmount: session.expectedCashAmount,
    countedCashAmount: session.countedCashAmount,
    cashDifference: session.cashDifference,
    expectedNegative: isExpectedNegative(session.expectedCashAmount),
  };
}

/** Un turno con sus movimientos y las órdenes que archivó al cerrar. Abierto: totales
 * en vivo + `ordersToClose`. Cerrado: el arqueo guardado, sin recalcular. */
export async function getById({ tenantId, id }) {
  await assertEnabled(tenantId);

  const session = await prisma.cashRegisterSession.findFirst({
    where: { id, tenantId },
    include: {
      movements: { ...MOVEMENT_INCLUDE, orderBy: { createdAt: "asc" } },
    },
  });

  if (!session) {
    throw createError("Caja no encontrada", "CASH_SESSION_NOT_FOUND", 404);
  }

  const [orders, ordersToClose, movements] = await Promise.all([
    prisma.order.findMany({
      where: { tenantId, cashSessionId: session.id },
      select: SESSION_ORDER_SELECT,
      orderBy: { createdAt: "asc" },
    }),
    session.status === "OPEN" ? summarizeArchivable(prisma, { tenantId }) : null,
    decorateMovements(session.movements),
  ]);

  return {
    ...session,
    movements,
    orders,
    ordersToClose,
    summary: movementAxes(movements),
    totals:
      session.status === "OPEN"
        ? buildArqueo({ openingAmount: session.openingAmount, movements })
        : snapshotTotals(session),
  };
}
