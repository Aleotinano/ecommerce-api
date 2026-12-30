import { evaluateOrder } from "./state.js";
import {
  collectionOf,
  deliveryStateOf,
  publicDeliveryStatus,
} from "./delivery-state.js";
import {
  buildOrderWhatsappLink,
  buildCourierWhatsappLink,
} from "./whatsapp-link.js";
import { lineSubtotal, roundMoney } from "../../../shared/domain/price.js";
import { DEFAULT_SALE_UNIT, saleUnitLabel, saleUnitStep } from "../../../shared/domain/sale-unit.js";
import { logger } from "../../../shared/infra/logger.js";
import { serviceBookingOf } from "../../../shared/domain/service-booking.js";
import { orderTrackingCutoff, orderTrackingToken } from "../../../shared/utils/tokens.js";
import { storeUrlFor } from "../../../shared/utils/store-url.js";
import { estimatedReadyOf, prepTimeOf } from "../../../shared/domain/prep-time.js";

const log = logger.child({ module: "orders-view" });

// Estado de la orden según el motor (modules/orders/lib/state.js): qué le falta para
// producirse y cómo viene el dinero. Va en las respuestas del backoffice para que
// el panel pueda deshabilitar el botón CON EL MOTIVO en vez de dejar que la
// persona apriete y se coma un 409.
export function stateOf(order) {
  const { payment, blockers, canProduce } = evaluateOrder(order);
  return { payment, blockers, canProduce };
}

// El estado público de reparto (PENDING / EN_ROUTE / DELIVERED), el que lee el
// storefront. Sale del mismo `deliveryStateOf` que el tablero, así el cliente y el
// admin no pueden ver cosas distintas. `null` = no aplica (retiro, o cancelada).
function deliveryStatusOf(order) {
  return publicDeliveryStatus(deliveryStateOf(order));
}

// El reparto completo, para el staff: en qué vuelta va, los dos relojes, qué pasó
// en la puerta y cuánto trae el cadete de esta orden. `collect` sale de la misma
// cuenta que después usa la rendición (`collectionOf`), así la suma del tablero es
// la que el backend va a esperar.
export function deliveryOf(order) {
  const deliveryState = deliveryStateOf(order);

  return {
    deliveryState,
    deliveryRun: order.deliveryRun
      ? {
          id: order.deliveryRun.id,
          createdAt: order.deliveryRun.createdAt,
          departedAt: order.deliveryRun.departedAt,
          lastEventAt: order.deliveryRun.lastEventAt,
        }
      : null,
    runPosition: order.runPosition,
    attemptFailedAt: order.attemptFailedAt,
    attemptFailedReason: order.attemptFailedReason,
    retryQueuedAt: order.retryQueuedAt,
    deliveredAt: order.deliveredAt,
    deliveredBy: order.deliveredBy,
    deliveredById: order.deliveredById,
    collectedVia: order.collectedVia,
    courierSettlementId: order.courierSettlementId,
    collect: deliveryState ? collectionOf(order) : null,
  };
}

// Lo que se le prometió al cliente: la duración que vio al comprar y, desde que el
// local lo acepta, para cuándo va a estar listo.
export function readyOf(order) {
  return { prepTime: prepTimeOf(order), estimatedReady: estimatedReadyOf(order) };
}

// Cómo se entrega y cómo se paga: el mismo bloque va en casi todas las
// respuestas de orden, así que se arma en un solo lugar.
export function fulfillmentOf(order) {
  return {
    fulfillmentMethod: order.fulfillmentMethod,
    deliveryStatus: deliveryStatusOf(order),
    addressText: order.addressText,
    addressLat: order.addressLat,
    addressLng: order.addressLng,
    addressDetails: order.addressDetails,
    addressMapsUrl: order.addressMapsUrl,
    // Snapshot pactado (null = no se cobró envío: PICKUP, tenant sin cobro, o
    // mostrador/bot que el admin todavía no cargó a mano). `itemsSubtotal` es
    // el derivado: `order.total` incluye el envío, así que se resta acá para
    // no tener una tercera columna monetaria en la DB.
    deliveryFee: order.deliveryFee,
    deliveryZoneName: order.deliveryZoneName ?? null,
    itemsSubtotal: roundMoney(order.total - (order.deliveryFee ?? 0)),
    paymentMethod: order.paymentMethod,
    paymentNote: order.paymentNote,
    cashAmount: order.cashAmount,
    transferAmount: order.transferAmount,
    // Con cuánto abona el cliente. El VUELTO no va acá sino en `payment.cash`
    // (stateOf): es un derivado de lo que todavía falta cobrar, y este bloque
    // guarda lo pactado, no lo calculado.
    cashChangeFor: order.cashChangeFor,
    // Contacto de quien recibe. Va acá —y no solo en el listado— para que la
    // respuesta del review traiga el teléfono recién cargado y el panel lo
    // muestre sin recargar.
    contactPhone: order.contactPhone,
    contactName: order.contactName,
  };
}

// Deep-link de WhatsApp con el pedido redactado (modules/orders/lib/whatsapp-link.js).
// Best-effort, igual que el email de cambio de estado: la orden ya está creada
// y confirmada en DB, así que un problema armando el link no puede tumbar la
// respuesta. Devuelve null si el tenant no tiene un teléfono usable.
export function buildWhatsappBlock(order) {
  try {
    return buildOrderWhatsappLink({
      order,
      config: order.tenant?.config ?? {},
    });
  } catch (error) {
    log.error(
      { err: error, orderId: order.id },
      "no se pudo armar el link de WhatsApp del pedido",
    );
    return null;
  }
}

// El link que el negocio le manda a quien compró. `null` si el pedido no salió de la
// tienda, si ya venció o si su token es de antes de que saliera del id.
export function trackingUrlOf(order) {
  if (!order.trackingTokenHash || order.createdAt < orderTrackingCutoff()) return null;

  const { token, tokenHash } = orderTrackingToken(order.id);
  if (tokenHash !== order.trackingTokenHash) return null;

  return `${storeUrlFor(order.tenant?.slug)}/pedido/${token}`;
}

// Best-effort igual que `buildWhatsappBlock`: `null` sin repartidor asignado,
// sin haber intentado nada — no es un error, es el caso normal antes de
// despachar.
export function buildCourierWhatsappBlock(order) {
  if (!order.courier) return null;

  try {
    return buildCourierWhatsappLink({
      order,
      courier: order.courier,
      config: order.tenant?.config ?? {},
      // Cuánto cobrar al entregar: CASH → lo que falta del total; MIXED →
      // solo la parte pactada en efectivo; TRANSFER ya confirmada → 0. Es la
      // misma cuenta con la que después se le toma la rendición.
      collect: collectionOf(order).CASH,
    });
  } catch (error) {
    log.error(
      { err: error, orderId: order.id },
      "no se pudo armar el link de WhatsApp del repartidor",
    );
    return null;
  }
}

// En qué unidad está expresada la `cantidad` de la línea. Mismo nombre que en el
// catálogo A PROPÓSITO: el front ya mapea `saleUnit`/`saleUnitLabel` de un producto, y
// dos nombres para el mismo dato terminan diciendo cosas distintas de la misma fila.
// Se lee EN VIVO del producto, sin snapshot — igual que `nombre` e `image` acá abajo.
// El rótulo lo computa la extensión de shared/infra/prisma.js.
export function saleUnitOf(item) {
  const unit = item.product?.saleUnit ?? DEFAULT_SALE_UNIT;
  return {
    saleUnit: unit,
    saleUnitLabel: item.product?.saleUnitLabel ?? saleUnitLabel(unit),
    saleUnitStep: item.product?.saleUnitStep ?? saleUnitStep(unit),
  };
}

// Composición de un combo (childItems, ver modules/orders/lib/pricing.js)
// para exponer en las respuestas de orden — null si la línea no es un combo.
export function comboOf(item) {
  return item.childItems?.length
    ? item.childItems.map((child) => ({
        productId: child.productId,
        variantId: child.variantId,
        nombre: child.product?.name ?? child.variant?.sku,
        cantidad: child.quantity,
        ...saleUnitOf(child),
        attributes: child.variant?.attributes ?? {},
      }))
    : null;
}

/**
 * El pedido tal como lo ve UN CLIENTE, con o sin cuenta.
 *
 * Existe para que haya **un solo lugar** que decida eso. Lo comen las dos puertas
 * del detalle —`getById` (cliente logueado) y `trackByToken` (link de invitado)—
 * y si cada una armara su objeto, la segunda terminaría filtrando un campo que la
 * primera ya había decidido no mostrar.
 *
 * Lo que NO sale de acá, y por qué:
 *
 * - `stateOf` (blockers, canProduce, payment): es del backoffice. Al cliente no
 *   le sirve —ni le corresponde— saber que su pedido espera que alguien lo revise.
 * - `contactPhone` / `contactName`: el link de seguimiento es un portador, así que
 *   quien lo reciba reenviado no tiene por qué llevarse el teléfono de nadie. Del
 *   teléfono salen las cuatro últimas cifras (`contactPhoneEnding`): alcanzan para
 *   darse cuenta de que se escribió mal, y `canEditContact` dice si se puede corregir.
 * - `origin`, `reviewedAt`, `creationContext`, `userId`: interna del negocio.
 *
 * Lo que SÍ sale y conviene tener presente: `timeline[].nota` es texto que escribe
 * el personal (`OrderStatusHistory.note`). Ya se le mostraba al cliente con cuenta
 * y se mantiene igual, pero es la nota que hay que revisar si alguna vez se usa
 * ese campo para comentarios internos.
 */
export function customerOrderView(order) {
  // El contacto se saca del bloque de entrega en vez de no pedirlo: así, si
  // mañana `fulfillmentOf` suma un campo, entra solo acá y la decisión de qué
  // ocultar sigue estando escrita en un lugar.
  const { contactPhone, contactName, ...fulfillment } = fulfillmentOf(order);
  void contactName;

  return {
    id: order.id,
    status: order.status,
    paymentStatus: order.paymentStatus,
    ...fulfillment,
    contactPhoneEnding: contactPhone?.slice(-4) ?? null,
    canEditContact: order.status === "NEW",
    ...readyOf(order),
    transferConfirmedAt: order.transferConfirmedAt,
    // La seña completa: sin los tres campos, un consumidor del detalle no tiene
    // forma de saber que la orden la lleva ni si está confirmada.
    requiresDeposit: order.requiresDeposit,
    depositAmount: order.depositAmount,
    depositConfirmedAt: order.depositConfirmedAt,
    paymentConfirmedAt: order.paymentConfirmedAt,
    total: order.total,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    productos: order.orderItems.map((item) => ({
      id: item.id,
      productId: item.productId,
      variantId: item.variantId,
      nombre: item.product?.name ?? item.variant?.sku,
      description: item.product?.description,
      cantidad: item.quantity,
      ...saleUnitOf(item),
      precioUnitario: item.price,
      subtotal: lineSubtotal(item.price, item.quantity),
      attributes: item.variant?.attributes ?? {},
      image: item.variant?.img ?? item.product?.img ?? null,
      note: item.note,
      combo: comboOf(item),
      service: serviceBookingOf(item),
    })),
    timeline: (order.statusHistory ?? []).map((entry) => ({
      estado: entry.toStatus,
      nota: entry.note,
      fecha: entry.createdAt,
      // Campo agregado, no cambiado: distingue el avance que hizo el motor al
      // cumplirse las condiciones del que apretó una persona.
      automatico: entry.trigger === "AUTO",
    })),
  };
}
