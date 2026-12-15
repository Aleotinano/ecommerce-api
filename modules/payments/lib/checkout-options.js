import { storeUrlFor } from "../../../shared/utils/store-url.js";

/**
 * A dónde vuelve el comprador: al seguimiento de su pedido en la tienda, que lee el
 * estado real del backend, así que las tres salidas son la misma página.
 *
 * La vuelta automática va solo con https: Mercado Pago rechaza la preferencia entera
 * si la pide con una URL que no acepta (localhost), y eso dejaría sin cobrar.
 */
export function getReturnOptions(trackingToken, tenantSlug) {
  const url = `${storeUrlFor(tenantSlug)}/pedido/${encodeURIComponent(trackingToken)}`;

  return {
    back_urls: { success: url, failure: url, pending: url },
    ...(url.startsWith("https://") && { auto_return: "approved" }),
  };
}

// Mercado Pago documenta las fechas con offset y no con `Z`.
const ARGENTINA_OFFSET_MS = 3 * 60 * 60 * 1000;
const toMercadoPagoDate = (date) =>
  new Date(date.getTime() - ARGENTINA_OFFSET_MS).toISOString().replace("Z", "-03:00");

/** Hasta cuándo se puede empezar a pagar con el link. */
export function getValidityOptions({ from, to }) {
  return {
    expires: true,
    expiration_date_from: toMercadoPagoDate(from),
    expiration_date_to: toMercadoPagoDate(to),
  };
}

export function getPaymentMethods() {
  return {
    excluded_payment_methods: [],
    excluded_payment_types: [],
    installments: 1,
  };
}
