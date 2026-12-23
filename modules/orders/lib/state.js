import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";

/**
 * Motor de estados de las órdenes.
 *
 * Antes, las condiciones para mover una orden vivían como un bloque de ~50 ifs
 * adentro de `updateOrderStatus`, mezclando tres cosas distintas: si la
 * transición es válida, si los datos del pedido están completos y si el dinero
 * que hacía falta ya entró. Eso tenía dos costos: nadie podía preguntar "¿qué le
 * falta a esta orden?" sin intentar el cambio y comerse un 409, y no había forma
 * de avanzar el estado solo cuando las condiciones se cumplían.
 *
 * Acá vive esa lógica, y todo es PURO: recibe la orden ya cargada y devuelve datos.
 * Por eso se puede testear sin base y lo pueden consumir el servicio, el controller
 * y el bot por igual.
 */

/**
 * Transiciones válidas por estado. Una orden solo avanza: nunca vuelve a un
 * estado anterior (si alguien marcó PROCESSING por error, el camino es cancelar,
 * igual que antes de este módulo). READY es un paso OPCIONAL: PROCESSING →
 * COMPLETED sigue siendo válido para no obligar a nadie a un click nuevo.
 *
 * COMPLETED y CANCELLED son terminales: sus errores tienen código propio
 * (ORDER_ALREADY_*) porque el panel ya los distingue.
 */
export const ORDER_TRANSITIONS = {
  NEW: ["PROCESSING", "READY", "COMPLETED", "CANCELLED"],
  PROCESSING: ["READY", "COMPLETED", "CANCELLED"],
  READY: ["COMPLETED", "CANCELLED"],
  COMPLETED: [],
  CANCELLED: [],
};

/**
 * Estados que exigen que la orden esté "buena para producir" (revisada, con los
 * datos completos y con el dinero que corresponda ya cobrado). CANCELLED queda
 * afuera a propósito: siempre se puede cancelar.
 */
export const PRODUCTION_STATUSES = ["PROCESSING", "READY", "COMPLETED"];

/**
 * Los estados de los que no se sale: la orden terminó, para bien o para mal.
 *
 * **Derivado**, no escrito a mano: un estado es terminal si no tiene a dónde ir.
 * Poner `["COMPLETED", "CANCELLED"]` en una constante suelta sería una segunda copia
 * de lo que ya dice `ORDER_TRANSITIONS`, y un estado terminal nuevo quedaría bien
 * clasificado en un lado y mal en el otro. Es lo que decide qué se puede archivar
 * (modules/orders/lib/archive.js).
 */
export const TERMINAL_STATUSES = Object.freeze(
  Object.keys(ORDER_TRANSITIONS).filter(
    (status) => ORDER_TRANSITIONS[status].length === 0
  )
);

/**
 * Signo de cada tipo de fila del libro de cobros. El monto guardado es siempre
 * positivo (`CHECK amount > 0`); el signo vive acá, en un solo lugar, para que no
 * exista la posibilidad de un cobro de −50 escrito por un caller distraído.
 */
export const PAYMENT_SIGN = {
  DEPOSIT: 1,
  PAYMENT: 1,
  REFUND: -1,
};

// Medio centavo. Es tolerancia de `Float`, no una regla de negocio: sin esto,
// `4500.000000000001 >= 4500` decide si un pedido se produce o no.
export const MONEY_EPS = 0.005;

/**
 * Cuánto se espera cobrar por cada vía, según cómo se pactó el pago. Es la
 * fórmula que hasta ahora estaba implícita en los ifs de `paymentMethod`:
 * MIXED reparte según el desglose, CASH/TRANSFER van al total, y una orden sin
 * método pactado (las que crea el bot) no espera nada por ninguna vía todavía.
 * MERCADOPAGO tampoco espera nada a mano: lo cobra el webhook, y si no se paga
 * online, lo que falta se ve en `pending` como en cualquier orden.
 */
export function expectedByChannel(order) {
  const total = Number(order.total ?? 0);

  if (order.paymentMethod === "MIXED") {
    return {
      CASH: roundMoney(Number(order.cashAmount ?? 0)),
      TRANSFER: roundMoney(Number(order.transferAmount ?? 0)),
    };
  }
  if (order.paymentMethod === "CASH") return { CASH: roundMoney(total), TRANSFER: 0 };
  if (order.paymentMethod === "TRANSFER") return { CASH: 0, TRANSFER: roundMoney(total) };

  return { CASH: 0, TRANSFER: 0 };
}

/**
 * Lo que falta por cada vía: lo pactado menos lo que ya entró por ahí. Se calcula
 * acá adentro —y no en la función exportada de más abajo— para que las DOS ramas de
 * `paymentSummary` (la real y la estimada) publiquen el mismo número con la misma
 * fórmula. Es lo que el panel muestra como "Transferencia $18.000 / Efectivo $10.300"
 * abajo del "falta cobrar".
 *
 * Topeado en lo que falta en total: si una parte entró por una vía distinta a la
 * pactada, la otra ya no se debe entera, y cobrarla entera sería cobrar de más.
 */
function channelPending(expected, byChannel, pending) {
  const owed = (channel, cap) =>
    roundMoney(Math.max(Math.min(expected[channel] - (byChannel[channel] ?? 0), cap), 0));

  const TRANSFER = owed("TRANSFER", pending);
  return { CASH: owed("CASH", pending - TRANSFER), TRANSFER };
}

/**
 * Con cuánto dijo el cliente que abona y cuánto vuelto hay que prepararle.
 *
 * El vuelto se calcula contra lo que FALTA en efectivo, no contra lo pactado: si ya
 * se cobró una parte, lo que hay que devolver baja solo. `changeFor` lo carga el
 * cliente en el checkout (`Order.cashChangeFor`) y es null en la enorme mayoría de
 * las órdenes — el objeto va igual, con nulls adentro, para que el front no tenga
 * que defenderse de una clave faltante.
 */
function cashChange(order, pending) {
  const changeFor = order.cashChangeFor == null ? null : roundMoney(Number(order.cashChangeFor));

  return {
    changeFor,
    change: changeFor == null ? null : roundMoney(Math.max(changeFor - pending.CASH, 0)),
  };
}

/**
 * Reconstrucción aproximada del dinero cuando el libro de cobros NO viene cargado
 * (una query que no lo incluyó). Es exactamente lo que se podía deducir antes de
 * que el libro existiera: el total si el cobro está cerrado, la seña si solo se
 * confirmó la seña, cero si no entró nada.
 *
 * Existe para que una consulta sin `include: { payments: true }` NO haga aparecer
 * blockers falsos: sin este fallback, "no cargué las filas" y "no cobré nada" se
 * verían igual, y una orden pagada quedaría trabada.
 */
function estimateFromSeals(order, total, expected) {
  const settled = ["PAID_IN_FULL", "APPROVED"].includes(order.paymentStatus);
  const paid = settled
    ? total
    : order.paymentStatus === "DEPOSIT_PAID"
      ? roundMoney(Number(order.depositAmount ?? 0))
      : 0;

  // El sello de transferencia no dice monto: se asume que cubrió lo que la orden
  // esperaba por esa vía, que es lo que significaba antes del libro.
  const byChannel = {
    CASH: 0,
    TRANSFER: order.transferConfirmedAt ? expected.TRANSFER : 0,
    GATEWAY: settled && order.paymentStatus === "APPROVED" ? total : 0,
  };
  const pending = roundMoney(Math.max(total - paid, 0));
  const pendingByChannel = channelPending(expected, byChannel, pending);

  return {
    total,
    paid,
    // Los sellos viejos no registraban devoluciones: lo que se pueda deducir de
    // ellos es siempre plata que entró.
    charged: paid,
    refunded: 0,
    pending,
    settled,
    expected,
    byChannel,
    pendingByChannel,
    cash: cashChange(order, pendingByChannel),
    estimated: true,
  };
}

/**
 * Resumen del dinero de la orden a partir del **libro de cobros**
 * (`OrderPayment`): cuánto entró, por qué vía, y cuánto falta.
 *
 * Es el único lugar del módulo que sabe cómo se guarda el dinero. Si el libro no
 * está cargado, cae a `estimateFromSeals` y lo marca con `estimated: true` para
 * que nadie confunda una estimación con la cuenta real.
 *
 * @param {object} order
 * @param {Array}  [payments] filas del libro; por defecto `order.payments`
 */
export function paymentSummary(order, payments = order?.payments) {
  const total = roundMoney(Number(order.total ?? 0));
  const expected = expectedByChannel(order);

  if (!Array.isArray(payments)) return estimateFromSeals(order, total, expected);

  const byChannel = { CASH: 0, TRANSFER: 0, GATEWAY: 0 };
  let paid = 0;
  // `charged` y `refunded` se llevan aparte porque `paid` ya viene neteado: sin
  // ellos, "cobré 5000 y devolví 5000" y "nunca cobré nada" son el mismo número.
  let charged = 0;
  let refunded = 0;

  for (const entry of payments) {
    const amount = Number(entry.amount ?? 0);
    const signed = (PAYMENT_SIGN[entry.kind] ?? 1) * amount;
    byChannel[entry.channel] = roundMoney((byChannel[entry.channel] ?? 0) + signed);
    paid = roundMoney(paid + signed);

    if (entry.kind === "REFUND") refunded = roundMoney(refunded + amount);
    else charged = roundMoney(charged + amount);
  }

  const pending = roundMoney(Math.max(total - paid, 0));
  const pendingByChannel = channelPending(expected, byChannel, pending);

  return {
    total,
    paid,
    charged,
    refunded,
    pending,
    settled: paid + MONEY_EPS >= total,
    expected,
    byChannel,
    pendingByChannel,
    cash: cashChange(order, pendingByChannel),
    entries: payments.length,
    estimated: false,
  };
}

/**
 * Cuánto falta cobrar por cada vía, según lo pactado. Es lo que evita cobrar dos
 * veces: `confirmPayment` sobre una orden que ya tuvo seña registra el remanente,
 * no el total de nuevo.
 *
 * Es un atajo sobre `paymentSummary().pendingByChannel` —el mismo número que viaja
 * en toda respuesta de orden— para los callers que no necesitan el resumen entero.
 *
 * Una orden sin `paymentMethod` no espera nada por ninguna vía (da 0 en las dos):
 * el caller tiene que tratar ese caso como un error explícito, no como "ya está
 * todo cobrado" — ver `resolvePaymentChannel` en modules/orders/lib/payment-ledger.js.
 */
export function pendingByChannel(order, payments = order?.payments) {
  return paymentSummary(order, payments).pendingByChannel;
}

/**
 * `Order.paymentStatus` a partir del libro. La columna se conserva —los listados
 * y las estadísticas filtran por SQL— pero pasa a ser un CACHE de esta función,
 * recalculado en la misma transacción cada vez que el libro cambia.
 *
 * `APPROVED` se preserva para lo que cobró MercadoPago, que es el valor que ese
 * webhook viene escribiendo desde siempre y que el panel ya distingue.
 */
export function derivePaymentStatus(order, payments = order?.payments) {
  const { total, paid, refunded, byChannel } = paymentSummary(order, payments);

  // Primera, y antes que `APPROVED`, a propósito: una orden que cobró MercadoPago
  // y se devolvió en efectivo conserva `byChannel.GATEWAY == total`, así que más
  // abajo `APPROVED` ganaría y la devolución quedaría invisible.
  //
  // Solo la devolución TOTAL cambia el estado. Una parcial sigue derivando de
  // `paid` (el enum no tiene `PARTIALLY_REFUNDED` y no vale una migración por
  // eso): el detalle queda en `payment.refunded`, que el panel sí puede mostrar.
  if (refunded > MONEY_EPS && paid <= MONEY_EPS) return "REFUNDED";

  if (total > 0 && (byChannel.GATEWAY ?? 0) + MONEY_EPS >= total) return "APPROVED";
  if (total > 0 && paid + MONEY_EPS >= total) return "PAID_IN_FULL";
  if (paid > MONEY_EPS) return "DEPOSIT_PAID";
  if (order.preferenceId) return "IN_PROCESS";

  return "PENDING";
}

/**
 * El requisito de DINERO para poder producir, en una sola regla:
 *
 * - Si el tenant usa seña, alcanza con la seña cobrada. Es el trato: se produce
 *   contra la seña, el saldo se cobra al entregar.
 * - Si no usa seña y el pago era por transferencia (total o parte del mixto), esa
 *   parte tiene que estar cobrada antes de ponerse a producir.
 * - En efectivo no se exige nada: se paga contraentrega.
 *
 * Antes eran dos guards que se pisaban: una orden con seña Y transferencia exigía
 * las dos confirmaciones, y la segunda terminaba sellando "cobré todo" cuando lo
 * que había entrado era solo la seña.
 */
function moneyBlocker(order, payment) {
  if (order.requiresDeposit) {
    const seña = roundMoney(Number(order.depositAmount ?? 0));

    // Sin monto de seña pactado no hay nada que comparar: se cae al estado de
    // pago, que es lo que se miraba antes de que el dinero tuviera montos.
    const cubierta =
      seña > 0
        ? payment.paid + MONEY_EPS >= seña
        : ["DEPOSIT_PAID", "PAID_IN_FULL", "APPROVED"].includes(order.paymentStatus);

    return cubierta
      ? null
      : {
          code: "DEPOSIT_NOT_CONFIRMED",
          message: "La seña debe estar confirmada antes de producir",
          details: { seña, cobrado: payment.paid },
        };
  }

  if (!["TRANSFER", "MIXED"].includes(order.paymentMethod)) return null;

  const esperado = payment.expected.TRANSFER;
  const cobrado = payment.byChannel?.TRANSFER ?? 0;
  if (payment.pendingByChannel.TRANSFER <= MONEY_EPS) return null;

  return {
    code: "TRANSFER_NOT_CONFIRMED",
    message: "La transferencia debe estar confirmada antes de producir",
    // `comprobantes` distingue las dos situaciones que antes se veían igual: "el
    // cliente todavía no mandó nada" y "hay un comprobante cargado esperando que
    // alguien lo mire". Como el comprobante no confirma por sí solo, este es el
    // único lugar donde el panel se entera de que hay algo para revisar.
    details: { esperado, cobrado, comprobantes: receiptCount(order) },
  };
}

/**
 * Comprobantes vivos de la orden. Sale del `_count` del include compartido de
 * modules/orders/lib/query.js; si la query no lo trajo da 0, igual que el resto del módulo,
 * que nunca inventa datos que no le pasaron.
 */
function receiptCount(order) {
  return order?._count?.receipts ?? 0;
}

/**
 * Qué le falta a la orden para poder producirse. Array vacío = no le falta nada.
 *
 * El orden importa: es el que decide qué error ve quien fuerza la transición a
 * mano, y se mantiene igual al que tenían los ifs originales para no cambiarle
 * el código de error a un panel que ya lo maneja.
 */
function collectBlockers(order, payment) {
  const blockers = [];

  const dinero = moneyBlocker(order, payment);
  if (dinero?.code === "DEPOSIT_NOT_CONFIRMED") blockers.push(dinero);

  if (!order.fulfillmentMethod || !order.paymentMethod) {
    blockers.push({
      code: "FULFILLMENT_INCOMPLETE",
      message:
        "Falta completar método de entrega y/o de pago antes de producir",
    });
  }

  // Alcanza con una de las dos: hay clientes que solo mandan el link de Maps que
  // comparten desde el teléfono, sin escribir la calle.
  if (
    order.fulfillmentMethod === "DELIVERY" &&
    !order.addressText &&
    !order.addressMapsUrl
  ) {
    blockers.push({
      code: "ADDRESS_MISSING",
      message: "Falta la dirección de entrega",
    });
  }

  if (dinero?.code === "TRANSFER_NOT_CONFIRMED") blockers.push(dinero);

  return blockers;
}

/**
 * Foto completa de la orden para decidir (y para mostrar en el panel).
 *
 * @param {object} order
 * @param {Array}  [payments] filas del libro de cobros; por defecto `order.payments`
 * Pasar a producir es siempre una decisión de una persona: `canProduce: true`
 * habilita el botón "Preparar" del panel, pero nada mueve `status` solo. Un avance
 * automático competía con la revisión por bloques del panel, que confirma de a una
 * parte por vez y necesita que la orden siga en `NEW` mientras tanto.
 *
 * @returns {{
 *   payment: object,        // resumen de dinero (ver paymentSummary)
 *   blockers: Array,        // qué falta para producir; vacío = nada
 *   canProduce: boolean,
 * }}
 */
export function evaluateOrder(order, payments = order?.payments) {
  const payment = paymentSummary(order, payments);
  const terminal = ["COMPLETED", "CANCELLED"].includes(order.status);
  const blockers = terminal ? [] : collectBlockers(order, payment);
  const canProduce = !terminal && blockers.length === 0;

  return { payment, blockers, canProduce };
}

/**
 * La orden la cargó un cliente (tienda o bot) y nadie de la casa la aceptó todavía.
 *
 * No es un blocker: aceptarla ES apretar "Preparar". Si fuera un blocker, el panel
 * necesitaría un click de "revisar" antes del de "preparar" para decir dos veces lo
 * mismo. Por eso `updateOrderStatus` sella la aceptación cuando una persona mueve la
 * orden, y solo rechaza cuando el que la mueve no es una persona (el webhook de
 * MercadoPago): un pago aprobado no es alguien de la casa diciendo "lo hacemos".
 */
export function needsAcceptance(order) {
  return order.origin !== "ADMIN" && order.reviewedById == null;
}

/**
 * Completar registra como cobrado lo que falte. Para el efectivo eso es correcto
 * (se cobra en mano al entregar), pero con seña la transferencia del saldo nunca
 * pasaba por `moneyBlocker` y quedaba anotada como cobrada sin que nadie viera el
 * comprobante.
 */
export function assertTransferSettled(order) {
  const falta = pendingByChannel(order).TRANSFER;
  if (falta <= MONEY_EPS) return;

  const error = createError(
    "Confirmá la transferencia del saldo antes de entregar la orden",
    "TRANSFER_NOT_CONFIRMED",
    409
  );
  error.details = { falta, comprobantes: receiptCount(order) };
  throw error;
}

export function assertAccepted(order) {
  if (!needsAcceptance(order)) return;

  throw createError(
    "Una persona de la casa tiene que aceptar la orden antes de producirla",
    "ORDER_NOT_REVIEWED",
    409
  );
}

/**
 * Valida que la transición pedida a mano sea posible. Lanza con los mismos
 * códigos/estados HTTP que antes del refactor.
 */
export function assertTransition(order, target) {
  if (order.status === "COMPLETED") {
    throw createError(
      "No se puede modificar una orden completada",
      "ORDER_ALREADY_COMPLETED",
      409
    );
  }

  if (order.status === "CANCELLED") {
    throw createError(
      "No se puede modificar una orden cancelada",
      "ORDER_ALREADY_CANCELLED",
      409
    );
  }

  if (!(ORDER_TRANSITIONS[order.status] ?? []).includes(target)) {
    throw createError(
      "Transición de estado no permitida",
      "INVALID_STATUS_TRANSITION",
      400
    );
  }
}

/**
 * Lanza el primer blocker como 409 si la orden no está en condiciones de
 * producirse. `evaluation` es opcional para no recalcular si el caller ya la
 * tiene.
 */
export function assertCanProduce(order, evaluation = evaluateOrder(order)) {
  const [blocker] = evaluation.blockers;
  if (!blocker) return;

  const error = createError(blocker.message, blocker.code, 409);
  if (blocker.details) error.details = blocker.details;
  throw error;
}
