/**
 * Las acciones de cobro del backoffice: los tres `confirm-*`, el registro directo
 * de una fila en el libro y la lectura del libro de una orden.
 *
 * Todas son atajos sobre `applyPayments` (`lib/payment-ledger.js`): lo suyo
 * es el guard —qué se puede confirmar y desde qué estado— y cuánto anotar. El
 * software nunca verifica que la plata haya entrado: registra que una persona la
 * dio por cobrada.
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";
import { MONEY_EPS, paymentSummary, pendingByChannel } from "../lib/state.js";
import {
  applyPayments,
  buildSettlementEntries,
  resolvePaymentChannel,
} from "../lib/payment-ledger.js";

function assertNotCancelled(order) {
  if (order.status !== "CANCELLED") return;

  throw createError(
    "No se puede cobrar una orden cancelada",
    "ORDER_ALREADY_CANCELLED",
    409
  );
}

/**
 * Acción admin: confirma la seña (el dueño verificó la transferencia a ojo).
 * Registra en el libro lo que falte de la seña y sella quién/cuándo; `paymentStatus`
 * queda en DEPOSIT_PAID como consecuencia de esa fila, no por escritura directa.
 * No mueve `status`: puede dejar la orden lista para producir, nada más.
 * Es independiente de `reviewOrder` (la seña suele confirmarse días después).
 * Solo opera si la orden requiere seña y lo cobrado todavía no la cubre.
 *
 * @param {string} [p.channel] `CASH`|`TRANSFER` — obligatorio si la orden es
 *   MIXED o todavía no tiene método de pago definido (ver `resolvePaymentChannel`).
 */
export async function confirmDeposit({ tenantId, orderId, confirmedById, channel }) {
  return applyPayments({
    tenantId,
    orderId,
    actorId: confirmedById,
    plan: (order) => {
      assertNotCancelled(order);

      if (!order.requiresDeposit) {
        throw createError("La orden no requiere seña", "DEPOSIT_NOT_REQUIRED", 409);
      }

      const depositAmount = roundMoney(Number(order.depositAmount ?? 0));

      // Una orden que exige seña sin monto pactado es un estado incoherente: antes
      // pasaba desapercibido (se sellaba un DEPOSIT_PAID sin plata detrás), ahora
      // no hay forma de anotarlo en el libro y se avisa.
      if (depositAmount <= 0) {
        throw createError(
          "La orden requiere seña pero no tiene monto de seña pactado",
          "DEPOSIT_AMOUNT_MISSING",
          409
        );
      }

      const missing = roundMoney(depositAmount - paymentSummary(order).paid);
      if (missing <= MONEY_EPS) {
        throw createError(
          "La seña ya está cobrada",
          "DEPOSIT_NOT_CONFIRMABLE",
          409
        );
      }

      return {
        entries: [
          { kind: "DEPOSIT", channel: resolvePaymentChannel(order, channel), amount: missing },
        ],
        extraData: {
          depositConfirmedById: confirmedById,
          depositConfirmedAt: new Date(),
        },
      };
    },
  });
}

/**
 * Acción admin: confirma que la transferencia del pago llegó (la revisa un
 * asistente a mano, no hay verificación automática — el software no
 * gestiona el dinero). Solo aplica al método de pago TRANSFER/MIXED de esta
 * orden. Como las otras dos confirmaciones, no mueve `status`.
 *
 * Registra en el libro **lo que falta por transferencia**, no el total: sobre una
 * orden con seña ya cobrada anota solo el remanente. Si lo que entró fue otra
 * cosa —el cliente transfirió una parte— se manda `amount` y manda ese número:
 * quien confirma está mirando el extracto bancario, el software no.
 *
 * Acepta los `receiptIds` del comprobante que se está mirando (ver
 * [[Comprobantes]] en modules/orders/order-receipts.service.js): quedan enlazados a la fila
 * del libro que genera esta confirmación. Subir el comprobante NO confirma —eso
 * lo sigue haciendo una persona—, pero confirmar sí puede registrar qué miró.
 *
 * @param {number} [p.amount] monto realmente recibido; por defecto, lo que falte
 *   por transferencia
 * @param {number[]} [p.receiptIds] comprobantes que respaldan esta confirmación
 */
export async function confirmTransfer({ tenantId, orderId, confirmedById, amount, receiptIds = [] }) {
  return applyPayments({
    tenantId,
    orderId,
    actorId: confirmedById,
    linkReceiptIds: receiptIds,
    plan: (order) => {
      assertNotCancelled(order);

      if (!["TRANSFER", "MIXED"].includes(order.paymentMethod)) {
        throw createError(
          "La orden no tiene transferencia pendiente de confirmar",
          "TRANSFER_NOT_APPLICABLE",
          409
        );
      }

      // El sello solo no alcanza para cortar: pudo haber entrado una parte, o haber
      // subido el total después.
      const missing = pendingByChannel(order).TRANSFER;
      if (order.transferConfirmedAt && missing <= MONEY_EPS) {
        throw createError(
          "La transferencia ya fue confirmada",
          "TRANSFER_ALREADY_CONFIRMED",
          409
        );
      }

      const received = roundMoney(Number(amount ?? missing));

      return {
        // Monto 0 = la transferencia ya estaba cubierta (típico: la seña era por
        // transferencia y cubría todo). Se sella igual, pero no se cobra dos veces.
        entries:
          received > 0
            ? [{ kind: "PAYMENT", channel: "TRANSFER", amount: received }]
            : [],
        extraData: {
          transferConfirmedById: confirmedById,
          transferConfirmedAt: new Date(),
        },
      };
    },
  });
}

/**
 * Acción admin: da por cobrado el total de la orden. Registra en el libro **lo
 * que falte** para llegar al total, por vía, y sella quién/cuándo; `PAID_IN_FULL`
 * sale de esas filas. No mueve `status`: cobrar y producir son ejes independientes.
 *
 * Es la contraparte manual del webhook de [[MercadoPago]] para los tenants que
 * cobran en efectivo o por transferencia: sin esto `PAID_IN_FULL` no lo escribía
 * ningún flujo y el estado de pago se quedaba en PENDING para siempre, incluso
 * en órdenes ya entregadas.
 *
 * **Cobrar el remanente, no el total, es lo que evita cobrar dos veces**: sobre
 * una orden con seña confirmada anota el saldo; sobre una MIXED con la
 * transferencia ya registrada, solo la parte en efectivo.
 *
 * Decide por lo que falta según el libro y no por `paymentStatus`: una orden devuelta
 * entera, o una pagada cuyo total subió, se vuelve a cobrar por acá. Igual que `confirmDeposit`/`confirmTransfer`: el software no verifica que la
 * plata haya entrado, solo registra que un humano la dio por cobrada.
 *
 * @param {string} [p.channel] en una orden `MIXED`, cobra SOLO esa vía: es el botón
 *   "Confirmar" que el panel tiene abajo de cada método, y deja la otra parte
 *   esperando (típico: se cobra el efectivo y la transferencia sigue sin comprobante).
 *   En el resto de los métodos es lo que fue siempre, el fallback para saber por qué
 *   vía entró la plata — obligatorio si la orden no tiene método definido.
 */
export async function confirmPayment({ tenantId, orderId, confirmedById, channel }) {
  return applyPayments({
    tenantId,
    orderId,
    actorId: confirmedById,
    plan: (order) => {
      assertNotCancelled(order);

      const { pending } = paymentSummary(order);
      if (pending <= MONEY_EPS) {
        throw createError(
          "La orden ya está cobrada",
          "PAYMENT_NOT_CONFIRMABLE",
          409
        );
      }

      const entries = buildSettlementEntries(order, channel);

      // El sello es "esta orden quedó cobrada", no "registré un cobro": cobrar solo el
      // efectivo de una MIXED no puede sellarla con la transferencia todavía en el aire.
      // Se compara contra lo que faltaba: si estas filas lo cubren, cierra.
      const cobrado = entries.reduce((sum, entry) => sum + Number(entry.amount), 0);
      const salda = cobrado + MONEY_EPS >= pending;

      return {
        entries,
        extraData: salda
          ? { paymentConfirmedById: confirmedById, paymentConfirmedAt: new Date() }
          : {},
      };
    },
  });
}

/**
 * Registro directo de un cobro (o de una devolución) en el libro:
 * `POST /orders/:id/payments`. Es la vía general —los tres `confirm-*` son
 * atajos sobre esto— y la que sirve para lo que no encaja en ellos: un pago
 * parcial a cuenta, una devolución, un cobro por una vía distinta a la pactada.
 *
 * @param {string} p.kind    `DEPOSIT` | `PAYMENT` | `REFUND`
 * @param {string} p.channel `CASH` | `TRANSFER` | `GATEWAY`
 * @param {number} p.amount  siempre positivo; el signo lo da `kind`
 * @param {boolean} [p.allowCancelled] solo el webhook: esa plata ya entró y, sin la
 *   fila, nadie se entera de que hay que devolverla
 */
export async function registerPayment({
  tenantId,
  orderId,
  kind,
  channel,
  amount,
  note,
  actorId,
  allowCancelled = false,
}) {
  return applyPayments({
    tenantId,
    orderId,
    actorId,
    plan: (order) => {
      // Sobre una orden cancelada solo tiene sentido devolver plata; cobrar, no.
      if (kind !== "REFUND" && !allowCancelled) assertNotCancelled(order);

      // Mercado Pago puede mandar el mismo aviso dos veces a la vez, y el chequeo del
      // webhook corre antes del bloqueo. La nota lleva el id del pago.
      const alreadyRecorded =
        channel === "GATEWAY" &&
        kind === "PAYMENT" &&
        order.payments.some((p) => p.channel === channel && p.kind === kind && p.note === note);
      if (alreadyRecorded) return { entries: [] };

      // Devolver más de lo que entró es un error de carga, no un caso de negocio:
      // dejaba el libro con `paid` negativo y todos los derivados (paymentStatus,
      // pendiente por vía, y mañana el arqueo de Caja) mintiendo en silencio.
      if (kind === "REFUND") {
        const { paid } = paymentSummary(order);
        const solicitado = roundMoney(Number(amount));

        if (solicitado > paid + MONEY_EPS) {
          const error = createError(
            "No se puede devolver más de lo que se cobró",
            "REFUND_EXCEEDS_PAID",
            409
          );
          error.details = { cobrado: paid, solicitado };
          throw error;
        }
      }

      return { entries: [{ kind, channel, amount, note }] };
    },
  });
}

/**
 * Libro de cobros de una orden, con el resumen de cuánto entró y cuánto falta.
 * Cada fila trae el movimiento de cuenta que la originó, si vino de uno: es la
 * prueba de que esa transferencia entró, a diferencia de un `confirmTransfer`.
 */
export async function getPayments({ tenantId, orderId }) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, tenantId },
    include: {
      payments: {
        orderBy: { confirmedAt: "asc" },
        include: {
          movement: {
            select: { id: true, externalId: true, receivedAt: true, payerName: true },
          },
        },
      },
    },
  });

  if (!order) {
    throw createError("Orden no encontrada", "ORDER_NOT_FOUND", 404);
  }

  return {
    payments: order.payments,
    summary: paymentSummary(order),
    pending: pendingByChannel(order),
  };
}
