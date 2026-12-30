/**
 * Deep-link "click to chat" de WhatsApp para mandar un pedido al negocio.
 *
 * Ojo con la confusión de nombres: esto NO es el bot (`services/whatsapp/`, que
 * habla con la Graph API de Meta para responder mensajes entrantes). Acá no hay
 * red ni DB: se arma una URL `wa.me` con el pedido ya redactado y el mensaje lo
 * termina enviando el cliente desde SU propio WhatsApp. Por eso no hacen falta
 * plantillas aprobadas por Meta ni token del tenant.
 *
 * Módulo puro, sin efectos: mismo espíritu que `buildOrderStatusEmail` en
 * shared/infra/mailer.js.
 */

import { normalizeCountryCode, normalizeCustomerPhone } from "../../../shared/utils/phone.js";
import { DEFAULT_SALE_UNIT, formatQuantity } from "../../../shared/domain/sale-unit.js";
import { lineSubtotal, roundMoney } from "../../../shared/domain/price.js";
import { expectedByChannel } from "./state.js";

// wa.me quiere el número en formato internacional, solo dígitos: sin "+", sin
// espacios, sin guiones ni paréntesis. Un teléfono argentino completo ronda los
// 12-13 dígitos; el rango E.164 real va de 8 a 15.
const MAX_PHONE_DIGITS = 15;

// A partir de cuántos dígitos, después del código de país, damos por hecho que
// el número YA venía en internacional. Mismo criterio que shared/utils/phone.js.
const MIN_INTERNATIONAL_DIGITS = 9;

/**
 * Normaliza el teléfono DEL NEGOCIO (texto libre que el admin carga en
 * `TenantConfig.socialWhatsapp` / `contactPhone`) al formato que acepta wa.me.
 *
 * Antes esto solo sacaba los no-dígitos y validaba el largo, y eso alcanzaba
 * mientras el admin escribiera el número completo con `+54`. Cuando no lo hacía
 * —"(011) 4555-1234", o directamente "2646064142"— el resultado pasaba la
 * validación y salía un `wa.me` roto: un link que existe, no da error y no le
 * llega a nadie. El caso del 0 nacional era el peor, porque el número se ve
 * bien escrito.
 *
 * Ahora, si no viene en internacional, se intenta reconstruir con los prefijos
 * del tenant (los mismos de `customerPhone*`) y se devuelve null si no se puede.
 * Un número que YA venía en internacional se respeta tal cual: si el admin puso
 * el país, sabe lo que escribió —puede ser una línea fija sin el 9 de móvil— y
 * no somos nadie para agregarle dígitos.
 *
 * @param {string|null|undefined} raw ej. "+54 9 11 5555-1234"
 * @param {object} [opts]
 * @param {string} [opts.country="54"] código de país del tenant
 * @param {string|null} [opts.area]    característica por defecto del tenant
 * @returns {string|null} ej. "5491155551234", o null si no es usable
 */
export function normalizeWaPhone(raw, opts = {}) {
  if (typeof raw !== "string") return null;

  const digits = raw.replace(/\D/g, "");
  if (!digits) return null;

  const country = normalizeCountryCode(opts.country) ?? "54";

  if (
    digits.startsWith(country) &&
    digits.length >= country.length + MIN_INTERNATIONAL_DIGITS
  ) {
    return digits.length <= MAX_PHONE_DIGITS ? digits : null;
  }

  return normalizeCustomerPhone(digits, { country, area: opts.area ?? null });
}

function formatMoney(amount, currency = "ARS") {
  const value = Number(amount) || 0;
  try {
    return new Intl.NumberFormat("es-AR", {
      style: "currency",
      currency: currency || "ARS",
      // Sin decimales cuando el monto es redondo (el caso normal): "$ 29.980"
      // se lee mejor que "$ 29.980,00" en un chat.
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    // Currency inválida en TenantConfig: no vale la pena romper el pedido.
    return `$${value}`;
  }
}

const FULFILLMENT_LABELS = {
  DELIVERY: "Envío a domicilio",
  PICKUP: "Retiro en el local",
};

const PAYMENT_LABELS = {
  CASH: "Efectivo",
  TRANSFER: "Transferencia",
  MIXED: "Mixto",
  MERCADOPAGO: "Mercado Pago",
};

/**
 * Link de Maps a mostrar: el que pegó el cliente o, si solo mandó coordenadas
 * (picker de mapa en el front), uno derivado. El derivado no se persiste.
 */
export function mapsLinkFor(order) {
  if (order.addressMapsUrl) return order.addressMapsUrl;
  if (order.addressLat != null && order.addressLng != null) {
    return `https://maps.google.com/?q=${order.addressLat},${order.addressLng}`;
  }
  // Último recurso: buscar la dirección escrita. Resuelve mal más seguido que
  // una coordenada, pero contra no mandar nada gana — las ventas de mostrador y
  // del bot nacen con `addressText` y nada más, y son justo las que el
  // repartidor no sabe dónde quedan.
  if (order.addressText) {
    return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(order.addressText)}`;
  }
  return null;
}

// Una línea del pedido. Los combos traen sus componentes en `childItems` (ver
// modules/orders/lib/pricing.js): se listan como sub-línea del padre, igual que `comboOf`
// en modules/orders/lib/order-view.js.
// "3x Empanadas" se lee bien; "3x Jamón crudo" cuando se vende por kilo, no — ahí la
// "x" sobra y la unidad es la que dice qué se está pidiendo. Para un producto por unidad
// (todos, hasta que alguien declare otra cosa) el mensaje sale carácter por carácter
// igual que antes de que existiera la columna: este es el único string ya existente que
// la unidad de venta toca.
function quantityText(item) {
  const unit = item.product?.saleUnit;
  return unit && unit !== DEFAULT_SALE_UNIT
    ? formatQuantity(item.quantity, unit)
    : `${item.quantity}x`;
}

function itemName(item, fallback) {
  const name = item.product?.name ?? item.variant?.sku ?? fallback;
  const options = Object.values(item.variant?.attributes ?? {}).filter(Boolean);
  return options.length ? `${name} (${options.join(", ")})` : name;
}

function itemLines(item, currency) {
  const name = itemName(item, "Producto");
  const subtotal = formatMoney(lineSubtotal(item.price, item.quantity), currency);
  const lines = [`• ${quantityText(item)} ${name} — ${subtotal}`];

  if (item.childItems?.length) {
    const parts = item.childItems.map(
      (child) => `${quantityText(child)} ${itemName(child, "?")}`
    );
    lines.push(`   ↳ ${parts.join(", ")}`);
  }

  if (item.note) {
    lines.push(`   (${item.note})`);
  }

  return lines;
}

function paymentLine(order, currency) {
  const label = PAYMENT_LABELS[order.paymentMethod] ?? order.paymentMethod;

  if (
    order.paymentMethod === "MIXED" &&
    order.cashAmount != null &&
    order.transferAmount != null
  ) {
    return `Pago: ${label} — ${formatMoney(order.cashAmount, currency)} efectivo + ${formatMoney(order.transferAmount, currency)} transferencia`;
  }

  return `Pago: ${label}`;
}

function cashChangeLine(order, currency) {
  if (order.cashChangeFor == null) return null;

  const paysWith = formatMoney(order.cashChangeFor, currency);
  if (order.fulfillmentMethod === "DELIVERY" && order.deliveryFee == null) {
    return `Paga con: ${paysWith}`;
  }

  const change = roundMoney(order.cashChangeFor - expectedByChannel(order).CASH);
  return change > 0
    ? `Paga con: ${paysWith} (vuelto ${formatMoney(change, currency)})`
    : "Paga justo";
}

// Sin precio de envío el total todavía no es el final: decirlo evita que el cliente
// crea que ese es el monto que va a pagar.
function totalLines(order, currency) {
  const total = formatMoney(order.total, currency);
  if (order.fulfillmentMethod !== "DELIVERY") return [`Total: ${total}`];
  if (order.deliveryFee == null) return ["Envío: a coordinar", `Total sin envío: ${total}`];

  const fee = order.deliveryFee === 0 ? "gratis" : formatMoney(order.deliveryFee, currency);
  return [`Envío: ${fee}`, `Total: ${total}`];
}

/**
 * Texto del pedido, listo para pre-cargar en WhatsApp.
 *
 * @param {object} p
 * @param {object} p.order  orden con `orderItems` (y sus `childItems`) incluidos
 * @param {object} [p.config] TenantConfig (solo se usa `currency`)
 * @returns {string}
 */
export function buildOrderWhatsappMessage({ order, config = {} }) {
  const currency = config.currency ?? "ARS";
  const lines = [`Hola! Te dejo mi pedido #${order.id}`];
  if (order.contactName) lines.push(`A nombre de: ${order.contactName}`);
  lines.push("");

  for (const item of order.orderItems ?? []) {
    lines.push(...itemLines(item, currency));
  }

  lines.push("", ...totalLines(order, currency), "");
  lines.push(paymentLine(order, currency));

  const cashChange = cashChangeLine(order, currency);
  if (cashChange) lines.push(cashChange);

  if (order.paymentNote) {
    lines.push(`Nota de pago: ${order.paymentNote}`);
  }

  if (order.fulfillmentMethod) {
    lines.push(
      `Entrega: ${FULFILLMENT_LABELS[order.fulfillmentMethod] ?? order.fulfillmentMethod}`
    );
  }

  if (order.fulfillmentMethod === "DELIVERY") {
    if (order.addressText) lines.push(`Dirección: ${order.addressText}`);

    const maps = mapsLinkFor(order);
    if (maps) lines.push(`Mapa: ${maps}`);

    if (order.addressDetails) lines.push(`Detalles: ${order.addressDetails}`);
  }

  return lines.join("\n");
}

/**
 * Deep-link completo para que el cliente mande el pedido al negocio.
 *
 * El número sale de `TenantConfig.socialWhatsapp` con fallback a `contactPhone`
 * (ambos son texto libre del branding). Si el tenant no tiene ninguno usable
 * devuelve null: el checkout no depende de esto, simplemente no hay link.
 *
 * @param {object} p
 * @param {object} p.order
 * @param {object} [p.config] TenantConfig
 * @returns {{ url: string, message: string, phone: string }|null}
 */
export function buildOrderWhatsappLink({ order, config = {} }) {
  // Los prefijos del tenant sirven para reparar un número del negocio cargado
  // sin código de país. Son los mismos que se usan con el teléfono del cliente:
  // un tenant opera en una sola región.
  const prefixes = {
    country: config.customerPhoneCountry ?? "54",
    area: config.customerPhoneArea ?? null,
  };

  const phone =
    normalizeWaPhone(config.socialWhatsapp, prefixes) ??
    normalizeWaPhone(config.contactPhone, prefixes);

  if (!phone) return null;

  const message = buildOrderWhatsappMessage({ order, config });

  return {
    url: `https://wa.me/${phone}?text=${encodeURIComponent(message)}`,
    message,
    phone,
  };
}

/**
 * Texto del pedido para el REPARTIDOR, no para el negocio: además de los items
 * trae la dirección, el mapa y —lo que `buildOrderWhatsappMessage` no dice—
 * cuánto tiene que cobrar al entregar.
 *
 * @param {object} p
 * @param {object} p.order   orden con `orderItems` incluidos (mismo shape que
 *                            `buildOrderWhatsappMessage`)
 * @param {object} [p.config] TenantConfig (solo se usa `currency`)
 * @param {number} p.collect cuánto cobrar en efectivo al entregar. Lo calcula
 *                            el CALLER como `pendingByChannel(order).CASH`
 *                            (modules/orders/lib/state.js) — no se importa acá
 *                            para no invertir el layering de `lib/` sobre el
 *                            dominio de órdenes, y para no duplicar la fórmula
 *                            del dinero en dos lugares. Ese número ya resuelve
 *                            los tres casos sin un `if` nuevo: CASH → lo que
 *                            falta del total; MIXED → solo la parte pactada en
 *                            efectivo; TRANSFER ya confirmada → 0.
 * @returns {string}
 */
function buildCourierWhatsappMessage({ order, config = {}, collect }) {
  const currency = config.currency ?? "ARS";
  const lines = [`Pedido #${order.id}`, ""];

  for (const item of order.orderItems ?? []) {
    lines.push(...itemLines(item, currency));
  }

  if (order.deliveryFee != null) {
    lines.push("", `Envío: ${formatMoney(order.deliveryFee, currency)}`);
  }
  lines.push(`Total: ${formatMoney(order.total, currency)}`, "");

  lines.push(
    collect > 0
      ? `A cobrar: ${formatMoney(collect, currency)} en efectivo`
      : "Ya está pagado (nada que cobrar)"
  );

  lines.push(`Cliente: ${order.contactName ?? "—"} — ${order.contactPhone ?? "sin teléfono"}`);

  if (order.addressText) lines.push(`Dirección: ${order.addressText}`);
  if (order.addressDetails) lines.push(`Detalles: ${order.addressDetails}`);

  const maps = mapsLinkFor(order);
  if (maps) lines.push(`Mapa: ${maps}`);

  return lines.join("\n");
}

/**
 * Deep-link para que el ADMIN le mande el pedido al repartidor. `courier.phone`
 * ya viene normalizado E.164 (se validó al cargar el repartidor), así que a
 * diferencia de `buildOrderWhatsappLink` no hace falta reconstruirlo con los
 * prefijos del tenant — si no es un teléfono usable, no debería haber pasado
 * el alta.
 *
 * @param {object} p
 * @param {object} p.order
 * @param {object} p.courier {name, phone}
 * @param {object} [p.config] TenantConfig
 * @param {number} p.collect ver `buildCourierWhatsappMessage`
 * @returns {{ url: string, message: string, phone: string }|null}
 */
export function buildCourierWhatsappLink({ order, courier, config = {}, collect }) {
  const phone = typeof courier?.phone === "string" ? courier.phone.replace(/\D/g, "") : "";
  if (!phone) return null;

  const message = buildCourierWhatsappMessage({ order, config, collect });

  return {
    url: `https://wa.me/${phone}?text=${encodeURIComponent(message)}`,
    message,
    phone,
  };
}

// Una parada del recorrido. `collect` ya viene resuelto por el caller (ver
// `buildCourierRouteMessage`), y la sangría de tres espacios es lo único que
// separa visualmente los datos de una entrega de la siguiente en un chat, donde
// no hay viñetas ni tabla.
function routeStopLines(stop, position, currency) {
  const who = stop.contactName?.trim() || `Pedido #${stop.id}`;
  const where = stop.addressText?.trim();

  const lines = [where ? `${position}) ${who} — ${where}` : `${position}) ${who}`];

  if (stop.addressDetails) lines.push(`   ${stop.addressDetails}`);

  lines.push(
    stop.collect > 0
      ? `   Cobrar ${formatMoney(stop.collect, currency)} en efectivo`
      : "   Ya está pagado"
  );

  const maps = mapsLinkFor(stop);
  if (maps) lines.push(`   ${maps}`);

  return lines;
}

/**
 * Todas las entregas que el repartidor tiene encima, en UN mensaje.
 *
 * A diferencia de `buildCourierWhatsappMessage`, NO lista los productos: al
 * repartidor le importa dónde, cuánto cobrar y cómo llegar, y el texto viaja
 * URL-encoded adentro de un `wa.me` —cada tilde son 6 caracteres— así que el
 * largo es el recurso escaso. Los items ya los tiene el negocio en la bolsa.
 *
 * `unlocated` son las entregas sin coordenada (mostrador, bot): van al final
 * porque no se pudieron ordenar por cercanía ni entrar al link del viaje, y
 * mezclarlas con las demás le haría creer que la secuencia es un recorrido.
 *
 * `collect` de cada parada lo calcula el CALLER como `pendingByChannel(order).CASH`
 * (modules/orders/lib/state.js): importar el motor de dinero desde `lib/` invertiría
 * el layering, y ese número ya resuelve CASH, MIXED y TRANSFER confirmada sin un
 * `if` acá.
 */
function buildCourierRouteMessage({
  courier,
  stops = [],
  unlocated = [],
  route = null,
  config = {},
}) {
  const currency = config.currency ?? "ARS";
  const count = stops.length + unlocated.length;
  const saludo = courier?.name ? `Hola ${courier.name}, tenés` : "Tenés";

  const lines = [`${saludo} ${count} ${count === 1 ? "entrega" : "entregas"}.`, ""];

  stops.forEach((stop, i) => {
    lines.push(...routeStopLines(stop, i + 1, currency), "");
  });

  if (unlocated.length) {
    lines.push("Sin ubicación exacta:", "");
    unlocated.forEach((stop, i) => {
      lines.push(...routeStopLines(stop, stops.length + i + 1, currency), "");
    });
  }

  if (route?.url) {
    lines.push(`Ruta completa: ${route.url}`);
    if (route.omitted > 0) {
      lines.push(
        `(Las últimas ${route.omitted} quedaron fuera del mapa del viaje: abrilas con su link.)`
      );
    }
  }

  if (config.deliveriesUrl) {
    lines.push("", `Marcá las entregas acá: ${config.deliveriesUrl}`);
  }

  return lines.join("\n").trimEnd();
}

/**
 * Deep-link para mandarle el recorrido completo al repartidor. `courier.phone`
 * ya viene normalizado E.164 del alta, igual que en `buildCourierWhatsappLink`.
 *
 * Devuelve `null` sin teléfono usable o sin ninguna entrega: mandar "tenés 0
 * entregas" es peor que no ofrecer el botón.
 */
export function buildCourierRouteLink({ courier, stops = [], unlocated = [], route = null, config = {} }) {
  const phone = typeof courier?.phone === "string" ? courier.phone.replace(/\D/g, "") : "";
  if (!phone) return null;
  if (!stops.length && !unlocated.length) return null;

  const message = buildCourierRouteMessage({ courier, stops, unlocated, route, config });

  return {
    url: `https://wa.me/${phone}?text=${encodeURIComponent(message)}`,
    message,
    phone,
  };
}
