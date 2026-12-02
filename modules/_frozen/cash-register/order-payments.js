import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";
import { ORDER_KIND_TO_TYPE, ORDER_TYPE_TO_CATEGORY } from "./internal/constants.js";
import { ensureSystemCategories } from "./internal/categories.js";
import { requireOpenSession } from "./internal/session.js";
import { isCashRegisterOn } from "../../../shared/domain/cash-register.js";

/**
 * Un movimiento de caja por fila del libro de cobros. Usa el `tx` del caller y no
 * abre transacción propia: el cobro y su impacto en el arqueo entran juntos.
 *
 * @param {object} p
 * @param {Array}  p.payments filas de `OrderPayment` YA creadas (con `id`)
 * @returns {Promise<{movements: number, sessionId: number|null}>}
 */
export async function recordOrderPayments(
  tx,
  { tenantId, orderId, payments = [], actorId = null },
) {
  const delCajon = payments.filter((payment) => payment.channel !== "GATEWAY");

  if (!delCajon.length) return { movements: 0, sessionId: null };

  // De la base y no del cache de TenantConfigModel.get (TTL 600s): de este flag depende un guard.
  const config = await tx.tenantConfig.findUnique({
    where: { tenantId },
    select: { cashRegisterEnabled: true },
  });

  if (!isCashRegisterOn(config)) return { movements: 0, sessionId: null };

  // Un cobro fuera de turno dejaría el arqueo siempre mal. Corre en la tx del
  // caller, así que el 409 deja la orden SIN el cobro sellado.
  const session = await requireOpenSession(tenantId, tx);
  const reservadas = await ensureSystemCategories(tenantId, tx);

  const data = delCajon.map((payment) => {
    const type = ORDER_KIND_TO_TYPE[payment.kind];

    if (!type) {
      throw createError(
        `Cobro de tipo "${payment.kind}" sin movimiento de caja equivalente`,
        "CASH_MOVEMENT_KIND_UNMAPPED",
        500,
      );
    }

    const orden = payment.orderId ?? orderId;

    return {
      tenantId,
      sessionId: session.id,
      type,
      channel: payment.channel,
      amount: roundMoney(Number(payment.amount)),
      categoryId: reservadas.get(ORDER_TYPE_TO_CATEGORY[type])?.id ?? null,
      orderId: orden,
      orderPaymentId: payment.id,
      note: `Orden #${orden}`,
      createdById: actorId ?? payment.confirmedById ?? null,
    };
  });

  // `skipDuplicates` + el UNIQUE de `orderPaymentId`: dos caminos no pueden duplicar el mismo cobro.
  await tx.cashMovement.createMany({ data, skipDuplicates: true });

  return { movements: data.length, sessionId: session.id };
}
