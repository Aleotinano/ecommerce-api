import { createError } from "../../shared/utils/error.js";
import { paymentSummary } from "./state.js";

/**
 * Estado de REPARTO de una orden. No se guarda en ningún lado: se deriva de los
 * sellos de la orden y de su vuelta (`DeliveryRun`), igual que `paymentStatus`
 * sale del libro de cobros. Tampoco es un `OrderStatus`: la orden sigue READY
 * mientras viaja y recién se completa al rendirla.
 *
 * Es PURO y es la única fuente: el tablero, el tracking del cliente y los guards
 * de cada acción preguntan acá, así no pueden contestar cosas distintas.
 */

export const DELIVERY_STATES = Object.freeze({
  PENDING: "PENDING",
  ASSIGNED: "ASSIGNED",
  IN_TRANSIT: "IN_TRANSIT",
  FAILED_ATTEMPT: "FAILED_ATTEMPT",
  RETRY: "RETRY",
  DELIVERED: "DELIVERED",
  SETTLED: "SETTLED",
});

const S = DELIVERY_STATES;

/**
 * @param {object} order
 * @param {object|null} [run] la vuelta de la orden; por defecto `order.deliveryRun`
 * @returns {string|null} null = no se reparte (retiro en local, o cancelada)
 */
export function deliveryStateOf(order, run = order?.deliveryRun) {
  if (order.fulfillmentMethod !== "DELIVERY") return null;
  if (order.status === "CANCELLED") return null;

  // Antes que `deliveredAt`: una COMPLETED sin entrega sellada es de antes de las
  // vueltas, o de un retiro que se reconvirtió. Terminó igual.
  if (order.status === "COMPLETED") return S.SETTLED;
  if (order.deliveredAt) return S.DELIVERED;
  if (order.deliveryRunId == null) return S.PENDING;

  // Falla en vez de adivinar: sin la vuelta no se sabe si salió, y contestar
  // ASSIGNED o IN_TRANSIT a ciegas le diría al cliente «ya salió» cuando no.
  if (!run) {
    throw createError(
      "Falta cargar la vuelta de la orden para saber su estado de reparto",
      "DELIVERY_RUN_NOT_LOADED",
      500
    );
  }

  if (!run.departedAt) return S.ASSIGNED;
  if (order.retryQueuedAt) return S.RETRY;
  if (order.attemptFailedAt) return S.FAILED_ATTEMPT;
  return S.IN_TRANSIT;
}

/** Los tres estados de la sección «En camino»: salió y todavía no se entregó. */
export const ON_THE_WAY_STATES = Object.freeze([S.IN_TRANSIT, S.FAILED_ATTEMPT, S.RETRY]);

/**
 * El estado público de siempre (`deliveryStatus` en las respuestas de orden, el
 * que lee el storefront). EN_ROUTE ahora es «salió», no «tiene cadete»: con
 * solo asignarlo el cliente leía «Ya salió del local».
 */
export function publicDeliveryStatus(state) {
  if (state == null) return null;
  if (ON_THE_WAY_STATES.includes(state)) return "EN_ROUTE";
  if (state === S.DELIVERED || state === S.SETTLED) return "DELIVERED";
  return "PENDING";
}

/**
 * Desde qué estados vale cada acción. Mismo patrón que `ORDER_TRANSITIONS`: los
 * guards de los endpoints no escriben condiciones propias, preguntan acá.
 *
 * Asignar a otro cadete vale mientras el pedido no se entregó: reemplazar a quien
 * no arrancó, o a quien se quedó sin nafta en la mitad, son casos reales.
 */
export const DELIVERY_ACTIONS = Object.freeze({
  assign: [S.PENDING, S.ASSIGNED, S.IN_TRANSIT, S.FAILED_ATTEMPT, S.RETRY],
  fail: [S.IN_TRANSIT, S.RETRY],
  retry: [S.FAILED_ATTEMPT],
  postpone: [S.FAILED_ATTEMPT],
  deliver: [S.IN_TRANSIT, S.FAILED_ATTEMPT, S.RETRY],
  undoDeliver: [S.DELIVERED],
  settle: [S.DELIVERED],
  updateLocation: [S.PENDING, S.ASSIGNED, S.IN_TRANSIT, S.FAILED_ATTEMPT, S.RETRY],
});

// El error cuando el estado NO admite la acción. Lo que ya terminó se dice igual
// para toda acción; el resto depende de qué se intentó.
const TERMINAL_ERRORS = {
  [S.DELIVERED]: ["La orden ya se entregó", "ORDER_ALREADY_DELIVERED"],
  [S.SETTLED]: ["La orden ya se rindió", "ORDER_ALREADY_SETTLED"],
};

const ACTION_ERRORS = {
  fail: {
    [S.FAILED_ATTEMPT]: ["Ya está marcado que no estaba", "DELIVERY_ALREADY_FAILED"],
  },
  retry: { default: ["La entrega no tiene un intento fallido", "DELIVERY_NOT_FAILED"] },
  postpone: { default: ["La entrega no tiene un intento fallido", "DELIVERY_NOT_FAILED"] },
  undoDeliver: { default: ["La orden no está entregada", "ORDER_NOT_DELIVERED"] },
  settle: { default: ["La orden no está entregada", "ORDER_NOT_DELIVERED"] },
};

const NOT_ON_THE_WAY = {
  [S.PENDING]: ["La orden no tiene repartidor asignado", "ORDER_NOT_ASSIGNED"],
  [S.ASSIGNED]: ["La vuelta todavía no salió", "ORDER_NOT_DEPARTED"],
};

function rejection(action, state) {
  const specific = ACTION_ERRORS[action]?.[state];
  if (specific) return specific;

  // `undoDeliver` y `settle` son justamente las acciones sobre lo entregado: para
  // ellas SETTLED es el único terminal que corta.
  if (TERMINAL_ERRORS[state]) return TERMINAL_ERRORS[state];

  return ACTION_ERRORS[action]?.default ?? NOT_ON_THE_WAY[state];
}

export function canDeliveryAction(state, action) {
  return (DELIVERY_ACTIONS[action] ?? []).includes(state);
}

/**
 * Lanza 409 si la acción no vale en el estado de reparto de la orden. Una orden
 * que no se reparte (retiro, cancelada) tiene los mismos códigos que ya usa el
 * despacho.
 *
 * @returns {string} el estado, para que el caller no lo recalcule
 */
export function assertDeliveryAction(order, action, run = order?.deliveryRun) {
  if (!DELIVERY_ACTIONS[action]) {
    throw createError(`Acción de reparto desconocida: "${action}"`, "DELIVERY_ACTION_UNKNOWN", 500);
  }

  if (order.status === "CANCELLED") {
    throw createError("No se puede modificar una orden cancelada", "ORDER_ALREADY_CANCELLED", 409);
  }
  if (order.fulfillmentMethod !== "DELIVERY") {
    throw createError("La orden no es de envío a domicilio", "ORDER_NOT_DELIVERY", 409);
  }

  const state = deliveryStateOf(order, run);
  if (canDeliveryAction(state, action)) return state;

  const [message, code] = rejection(action, state);
  const error = createError(message, code, 409);
  error.details = { deliveryState: state };
  throw error;
}

/** Salir es de la vuelta entera, no de un pedido. `activeOrders` = los que lleva. */
export function assertRunCanDepart(run, activeOrders) {
  if (run.departedAt) {
    throw createError("La vuelta ya salió", "RUN_ALREADY_DEPARTED", 409);
  }
  if (activeOrders === 0) {
    throw createError("La vuelta no tiene pedidos", "RUN_EMPTY", 409);
  }
}

/**
 * Lo que el cadete trae de una orden entregada, por vía: el número contra el que
 * se le cuenta la plata en la rendición.
 *
 * Es la MISMA cuenta que hace `buildSettlementEntries` al completar
 * (modules/orders/internal/payment-ledger.js) con el canal de «¿Cómo pagó?»:
 * si difirieran, el efectivo esperado de la rendición no sería el que después
 * entra a la caja, y la diferencia de rendición mentiría. Por eso sale de
 * `pending` y no de `pendingByChannel().CASH` salvo en MIXED: con una seña
 * cobrada por transferencia, el efectivo pactado de una orden CASH sigue siendo
 * el total, pero lo que falta es el total menos la seña.
 *
 * MIXED no pregunta «¿Cómo pagó?»: cada parte viaja por su vía pactada.
 */
export function collectionOf(order) {
  const { pending, pendingByChannel } = paymentSummary(order);
  if (pending <= 0) return { CASH: 0, TRANSFER: 0 };

  if (order.paymentMethod === "MIXED") {
    return { CASH: pendingByChannel.CASH, TRANSFER: pendingByChannel.TRANSFER };
  }

  const via = order.collectedVia ?? order.paymentMethod;
  return via === "TRANSFER"
    ? { CASH: 0, TRANSFER: pending }
    : { CASH: pending, TRANSFER: 0 };
}
