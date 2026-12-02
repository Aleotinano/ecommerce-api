/**
 * A partir de cuántas horas abierta se considera que nadie cerró la caja.
 *
 * 16 h cubre la jornada más larga de un local sin dar falso positivo (abrir a las
 * 9 y cerrar a medianoche son 15), y hace que una caja de ayer aparezca marcada
 * apenas alguien entra al panel a la mañana. No es configurable a propósito: es un
 * aviso, no una regla de plata, y un umbral por tenant sería una perilla más para
 * explicar.
 */
export const STALE_SESSION_HOURS = 16;

/** Campos de una etiqueta que se exponen siempre (nunca `tenantId`, es scoping interno). */
export const CATEGORY_FIELDS = {
  id: true,
  key: true,
  label: true,
  applies: true,
  position: true,
  isActive: true,
  isSystem: true,
};

export const MOVEMENT_INCLUDE = {
  include: { category: { select: CATEGORY_FIELDS } },
};

/** Select acotado: es lista ("qué se vendió"), no detalle — para eso está `GET /orders/:id`. */
export const SESSION_ORDER_SELECT = {
  id: true,
  status: true,
  total: true,
  paymentStatus: true,
  createdAt: true,
  contactName: true,
  user: { select: { id: true, username: true } },
};

/** Select acotado para la orden de un movimiento: "¿de quién es este cobro?", no el detalle. */
export const MOVEMENT_ORDER_SELECT = {
  id: true,
  contactName: true,
  origin: true,
  user: { select: { username: true } },
};

/** Movimientos que la caja anota a partir del libro de cobros de una orden. Ver `recordOrderPayments`. */
export const ORDER_KIND_TO_TYPE = {
  DEPOSIT: "ORDER_DEPOSIT",
  PAYMENT: "ORDER_PAYMENT",
  REFUND: "ORDER_REFUND",
};

/** Qué etiqueta reservada le toca a cada tipo de movimiento de orden. */
export const ORDER_TYPE_TO_CATEGORY = {
  ORDER_DEPOSIT: "venta",
  ORDER_PAYMENT: "venta",
  ORDER_REFUND: "devolucion",
};
