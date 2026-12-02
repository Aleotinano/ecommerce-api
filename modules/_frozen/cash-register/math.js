import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";
import { STALE_SESSION_HOURS } from "./internal/constants.js";

/** Aritmética pura de la caja: recibe movimientos cargados y devuelve números, sin
 * tocar la base. Se testea sin Postgres, igual que `modules/orders/lib/state.js`. */

/** Signo por tipo (`amount` guardado es SIEMPRE positivo). Un test lee el schema y
 * verifica que este mapa cubra TODO el enum `CashMovementType`. */
export const CASH_MOVEMENT_SIGN = {
  ORDER_DEPOSIT: 1,
  ORDER_PAYMENT: 1,
  ORDER_REFUND: -1,
  INCOME: 1,
  EXPENSE: -1,
};

/** Monto con signo de un movimiento. Único lugar que aplica el signo. */
export function signedAmount(movement) {
  const sign = CASH_MOVEMENT_SIGN[movement?.type];

  // Falla en vez de asumir +1: acá un signo desconocido falsearía plata contada.
  if (sign === undefined) {
    throw createError(
      `Tipo de movimiento de caja sin signo definido: "${movement?.type}"`,
      "CASH_MOVEMENT_TYPE_UNKNOWN",
      500
    );
  }

  return roundMoney(sign * Number(movement?.amount ?? 0));
}

/**
 * Resumen de una lista de movimientos: netos por vía, por tipo y por etiqueta.
 * `byCategory` solo cubre los manuales; los de orden ya se distinguen en `byType`.
 */
export function summarizeMovements(movements = []) {
  let cashNet = 0;
  let transferNet = 0;
  const byType = {};
  const byCategory = {};

  for (const movement of movements) {
    const signed = signedAmount(movement);

    if (movement.channel === "CASH") {
      cashNet = roundMoney(cashNet + signed);
    } else {
      transferNet = roundMoney(transferNet + signed);
    }

    byType[movement.type] = roundMoney((byType[movement.type] ?? 0) + signed);

    if (movement.categoryId != null) {
      const key = movement.category?.key ?? String(movement.categoryId);
      const bucket = byCategory[key] ?? {
        categoryId: movement.categoryId,
        label: movement.category?.label ?? null,
        total: 0,
        count: 0,
      };

      bucket.total = roundMoney(bucket.total + signed);
      bucket.count += 1;
      byCategory[key] = bucket;
    }
  }

  return {
    cashNet,
    transferTotal: transferNet,
    byType,
    byCategory,
    count: movements.length,
  };
}

/** Cajón en negativo = falta registrar un ingreso (no se bloquea, solo se avisa). Cero no es negativo. */
export function isExpectedNegative(expectedCashAmount) {
  return Number(expectedCashAmount ?? 0) < 0;
}

/**
 * Los dos números del turno, que contestan preguntas distintas y no hay que sumar
 * entre sí:
 *
 *  - **Cuánto se movió** (`cashNet`, `transferTotal`, `movedTotal`): la actividad del
 *    turno, por vía y en total. NO incluye el fondo de apertura — esa plata ya estaba.
 *  - **El arqueo del cajón** (`expectedCashAmount` → `countedCashAmount` →
 *    `cashDifference`): apertura + lo movido en efectivo, contra lo que una persona
 *    contó a mano. Diferencia negativa = falta plata.
 *
 * El arqueo es SOLO del efectivo, y es a propósito: las transferencias no están en el
 * cajón y nadie las cuenta al cerrar. Meterlas en el esperado haría que la diferencia
 * mienta todos los días (contar $10.000 del cajón contra un esperado que incluye
 * $8.000 que están en el banco es un faltante fantasma de $8.000).
 */
export function buildArqueo({
  openingAmount = 0,
  movements = [],
  countedCashAmount = null,
}) {
  const { cashNet, transferTotal } = summarizeMovements(movements);

  const expectedCashAmount = roundMoney(Number(openingAmount) + cashNet);

  const counted =
    countedCashAmount == null ? null : roundMoney(Number(countedCashAmount));

  return {
    // Lo que se movió, por vía y en total.
    cashNet,
    transferTotal,
    movedTotal: roundMoney(cashNet + transferTotal),

    // El arqueo, que es solo del cajón.
    expectedCashAmount,
    countedCashAmount: counted,
    cashDifference: counted == null ? null : roundMoney(counted - expectedCashAmount),
    expectedNegative: isExpectedNegative(expectedCashAmount),
  };
}

/** Hace cuánto está abierto el turno, en horas con un decimal. */
export function hoursOpen(openedAt, now = new Date()) {
  const desde = new Date(openedAt).getTime();
  if (Number.isNaN(desde)) return 0;

  return Math.round(Math.max(0, now.getTime() - desde) / 36e5 * 10) / 10;
}

/**
 * Caja que quedó abierta de más: alguien la abrió y nadie la cerró.
 *
 * No es un estado ni bloquea nada —el panel la pinta con un aviso y la persona
 * decide—, y por eso se DERIVA de `openedAt` en vez de escribirse: no hay ningún
 * proceso corriendo que pueda marcarla, el proyecto no tiene scheduler. Ver [[Caja]].
 */
export function isStaleSession(session, now = new Date()) {
  if (!session || session.status !== "OPEN") return false;

  return hoursOpen(session.openedAt, now) >= STALE_SESSION_HOURS;
}
