import { DEFAULTS } from "../../../config.js";

/**
 * A dónde vuelve el comprador: al seguimiento de su pedido en la tienda, que lee el
 * estado real del backend, así que las tres salidas son la misma página.
 *
 * La vuelta automática va solo con https: Mercado Pago rechaza la preferencia entera
 * si la pide con una URL que no acepta (localhost), y eso dejaría sin cobrar.
 */
export function getReturnOptions(trackingToken) {
  const base = DEFAULTS.STORE_APP_URL.replace(/\/$/, "");
  const url = `${base}/pedido/${encodeURIComponent(trackingToken)}`;

  return {
    back_urls: { success: url, failure: url, pending: url },
    ...(url.startsWith("https://") && { auto_return: "approved" }),
  };
}

export function getPaymentMethods() {
  return {
    excluded_payment_methods: [],
    excluded_payment_types: [],
    installments: 1,
  };
}
