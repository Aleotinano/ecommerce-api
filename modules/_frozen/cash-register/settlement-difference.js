import { roundMoney } from "../../../shared/domain/price.js";
import { MONEY_EPS } from "../../orders/lib/state.js";
import { ensureSystemCategories } from "./internal/categories.js";
import { requireOpenSession } from "./internal/session.js";
import { isCashRegisterOn } from "../../../shared/domain/cash-register.js";

/**
 * El turno en el que entra una rendición: null con la caja apagada, y 409
 * `CASH_SESSION_NOT_OPEN` con la caja prendida y sin turno. Se pide ANTES de
 * escribir nada: una rendición que dependa de la caja no puede quedar a medias.
 * De la base y no del cache de TenantConfig, igual que `recordOrderPayments`: de
 * este flag depende un guard.
 */
export async function settlementSession(tx, tenantId) {
  const config = await tx.tenantConfig.findUnique({
    where: { tenantId },
    select: { cashRegisterEnabled: true },
  });

  if (!isCashRegisterOn(config)) return null;
  return requireOpenSession(tenantId, tx);
}

/**
 * La «Diferencia de rendición» de un cadete como movimiento propio del turno.
 *
 * Los cobros de las órdenes rendidas entran por lo ESPERADO (uno por fila del
 * libro, `recordOrderPayments`). Si el cadete trajo otra cosa y nada lo anotara,
 * el cajón tendría menos de lo que la caja espera y el arqueo lo mostraría como
 * faltante del turno, que es otra cosa y la firma otra persona. Con este
 * movimiento, esperado = lo que de verdad entró.
 *
 * No es un tipo de movimiento nuevo: es un INCOME o un EXPENSE en efectivo con la
 * etiqueta reservada `diferencia-rendicion`, que nadie puede elegir a mano
 * (`resolveCategory`). Así el signo lo sigue dando `CASH_MOVEMENT_SIGN` y el
 * resumen por etiqueta la muestra sola.
 *
 * Corre en la `tx` de la rendición; el turno lo resolvió el caller.
 */
export async function recordSettlementDifference(
  tx,
  { tenantId, sessionId, settlement, courierName, actorId = null },
) {
  const difference = roundMoney(Number(settlement.difference));
  if (Math.abs(difference) < MONEY_EPS) return null;

  const reservadas = await ensureSystemCategories(tenantId, tx);

  return tx.cashMovement.create({
    data: {
      tenantId,
      sessionId,
      type: difference > 0 ? "INCOME" : "EXPENSE",
      channel: "CASH",
      amount: Math.abs(difference),
      categoryId: reservadas.get("diferencia-rendicion").id,
      payee: courierName,
      courierSettlementId: settlement.id,
      note: settlement.note,
      createdById: actorId,
    },
  });
}
