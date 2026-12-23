/**
 * La revisión admin: corregir una orden mientras sigue en `NEW` — cantidades,
 * entrega, pago, envío — y completar lo que le falte (típico en las órdenes del bot,
 * que nacen sin nada de eso). No es un paso obligatorio: aceptar la orden es
 * pasarla a producción (ver `needsAcceptance` en lib/state.js). Igual la sella como
 * aceptada, porque quien la corrige ya la miró.
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";
import { normalizeCustomerPhone } from "../../../shared/utils/phone.js";
import { orderItemsInclude } from "../lib/query.js";
import { lockOrders } from "../lib/delivery-runs.js";
import { coordsFromMapsUrl } from "../lib/maps-url.js";
import { derivePaymentStatus, MONEY_EPS, pendingByChannel } from "../lib/state.js";
import { priceItems } from "../lib/pricing.js";
import { serviceBookingOf } from "../../../shared/domain/service-booking.js";
import { assertMethodEnabled } from "../lib/guards.js";
import {
  DELIVERY_CONFIG_SELECT,
  loadDeliveryTiers,
  resolveDeliveryFee,
} from "../lib/delivery-fee.js";

/**
 * Acción admin: marca la orden como REVISADA (procedencia validada por un
 * humano). Permite corrección inline de cantidades antes de validar: si llegan
 * `items`, se re-resuelve precio y total SERVER-SIDE (nunca se confía en el
 * precio/total del cliente) sobre el precio de la compra, no el actual del catálogo, y se recalcula `depositAmount`. NO mueve `status`;
 * `paymentStatus` se vuelve a derivar del libro, porque el total pudo cambiar.
 *
 * @param {object} p
 * @param {number} p.tenantId
 * @param {number} p.orderId
 * @param {number} p.reviewedById   admin que valida
 * @param {Array|null} [p.items]    `[{ id, quantity, note? }]` correcciones,
 *                                  `id` es el OrderItem.id (no variantId: una
 *                                  orden puede tener 2 filas de la misma
 *                                  variante con notas distintas)
 * @param {object} [p.fulfillment] datos de entrega/pago a completar o
 *                                  corregir (típico en órdenes BOT, que
 *                                  nacen sin esto): fulfillmentMethod,
 *                                  addressText/Lat/Lng/Details/MapsUrl,
 *                                  paymentMethod, paymentNote,
 *                                  cashAmount/transferAmount, cashChangeFor —
 *                                  todos opcionales, solo se tocan los que
 *                                  vienen y lo que dependía de ellos (ver
 *                                  `dropStaleLocation` y `splitMixed`).
 */
export async function reviewOrder({
  tenantId,
  orderId,
  reviewedById,
  items = null,
  fulfillment = null,
}) {
  const hasEdits = Array.isArray(items) && items.length > 0;

  // Config del tenant, en una sola lectura: la característica telefónica (para
  // normalizar un número cargado a mano, igual que en el checkout), los métodos
  // habilitados y el porcentaje de seña. Antes eran dos queries condicionales
  // dentro y fuera de la transacción; el review siempre necesita al menos los
  // métodos, así que se trae una vez y se usa en los tres lugares.
  const flowConfig = await prisma.tenantConfig.findUnique({
    where: { tenantId },
    select: {
      customerPhoneCountry: true,
      customerPhoneArea: true,
      paymentMethodsEnabled: true,
      fulfillmentMethodsEnabled: true,
      depositPercentage: true,
      // Envío por escalones de distancia. Mismo round-trip, sin query nueva.
      ...DELIVERY_CONFIG_SELECT,
    },
  });

  const { order: reviewed, deliveryWarning } = await prisma.$transaction(async (tx) => {
    // Bloqueada: un cobro que entre a la vez tiene que ver el total nuevo, y el
    // `paymentStatus` de acá abajo, ese cobro.
    await lockOrders(tx, tenantId, [orderId]);

    const order = await tx.order.findFirst({
      where: { id: orderId, tenantId },
      include: { ...orderItemsInclude.include },
    });

    if (!order) {
      throw createError("Orden no encontrada", "ORDER_NOT_FOUND", 404);
    }

    if (order.status !== "NEW") {
      throw createError(
        "Solo se puede revisar una orden nueva",
        "ORDER_NOT_NEW",
        409
      );
    }

    const data = { reviewedById, reviewedAt: new Date() };
    // Se declara fuera del bloque de `hasEdits` porque el `total` final se
    // arma más abajo, ya con el envío resuelto.
    let editedItemsTotal = null;

    if (fulfillment) {
      for (const key of [
        "fulfillmentMethod",
        "addressText",
        "addressLat",
        "addressLng",
        "addressDetails",
        "addressMapsUrl",
        // Override manual del admin (mostrador/bot, que no cotizan solos —
        // ver assertDeliveryCoords). Se valida y puede pisarse más abajo si
        // finalFulfillmentMethod termina siendo PICKUP.
        "deliveryFee",
        "paymentMethod",
        "paymentNote",
        "cashAmount",
        "transferAmount",
        "cashChangeFor",
        "contactName",
      ]) {
        if (fulfillment[key] !== undefined) {
          data[key] = fulfillment[key];
        }
      }

      dropStaleLocation(order, data);

      // El teléfono no entra por el whitelist de arriba: es el único campo del
      // bloque que se guarda transformado, no tal cual vino. Es la vía por la
      // que se completan las órdenes viejas, que nacieron sin número.
      if (fulfillment.contactPhone !== undefined) {
        if (fulfillment.contactPhone === null) {
          data.contactPhone = null;
        } else {
          const normalized = normalizeCustomerPhone(fulfillment.contactPhone, {
            country: flowConfig?.customerPhoneCountry ?? "54",
            area: flowConfig?.customerPhoneArea ?? null,
          });
          if (!normalized) {
            throw createError(
              "El teléfono no parece válido. Revisá que tenga característica y número.",
              "INVALID_CONTACT_PHONE",
              400
            );
          }
          data.contactPhone = normalized;
        }
      }
    }

    if (hasEdits) {
      const orderItemIds = new Set(order.orderItems.map((it) => it.id));
      for (const edit of items) {
        if (!orderItemIds.has(edit.id)) {
          const error = createError(
            "El item no pertenece a la orden",
            "ORDER_ITEM_NOT_FOUND",
            404
          );
          error.details = { orderItemId: edit.id };
          throw error;
        }
      }

      // Re-resolvemos TODOS los items (con las cantidades/notas nuevas donde
      // las haya) para recomputar precio y total server-side. Sin chequeo de
      // stock: la orden ya existe y es a-pedido. Para una línea de combo,
      // `comboSelection` se reconstruye a partir de sus hijos actuales
      // (per-unidad-de-combo) — v1 solo permite reescalar cantidades vía
      // review, no agregar/quitar componentes del combo (ver [[Combos]]).
      const desired = order.orderItems.map((it) => {
        const edit = items.find((e) => e.id === it.id);
        return {
          productId: it.productId,
          variantId: it.variantId ?? undefined,
          quantity: edit ? edit.quantity : it.quantity,
          purchased: it,
          // "note" in edit distingue "no la mandó" (mantener la actual) de
          // "la mandó en null" (borrarla).
          note: edit && "note" in edit ? edit.note : it.note,
          // Reprogramar un turno es la corrección típica de un servicio ("el martes
          // no puedo, ¿el miércoles?"). Sin `service` en el edit, se conserva.
          service: edit?.service ?? serviceBookingOf(it) ?? undefined,
          comboSelection: it.childItems?.length
            ? it.childItems.map((c) => ({
                productId: c.productId,
                variantId: c.variantId ?? undefined,
                quantity: c.quantity / it.quantity,
              }))
            : undefined,
        };
      });

      const { pricedItems, total } = await priceItems(tx, tenantId, desired, {
        checkStock: false,
      });

      // Ya no hay unique([orderId, variantId]) (una orden puede tener dos
      // líneas del mismo producto con notas distintas), así que se actualiza
      // por id de fila. `pricedItems` preserva el orden de `desired`, que a
      // su vez viene de mapear `order.orderItems` en el mismo orden.
      for (const [index, pi] of pricedItems.entries()) {
        const original = order.orderItems[index];
        await tx.orderItem.update({
          where: { id: original.id },
          data: {
            quantity: pi.quantity,
            price: pi.price,
            note: pi.note,
            serviceDate: pi.serviceDate,
            serviceTime: pi.serviceTime,
            serviceRecipientName: pi.serviceRecipientName,
          },
        });

        for (const child of pi.comboChildren ?? []) {
          const existingChild = original.childItems.find(
            (c) => c.productId === child.productId && c.variantId === child.variantId
          );
          if (existingChild) {
            await tx.orderItem.update({
              where: { id: existingChild.id },
              data: { quantity: child.quantity },
            });
          }
        }
      }

      editedItemsTotal = total;
    }

    // Mismo invariante que en `create`, sobre el estado RESULTANTE: el review
    // puede haber cambiado el método de pago, los montos y/o el total (si
    // corrigió cantidades), y las tres cosas tienen que cerrar entre sí.
    let finalPaymentMethod = data.paymentMethod ?? order.paymentMethod;
    const finalFulfillmentMethod =
      data.fulfillmentMethod ?? order.fulfillmentMethod;

    // El review es la otra puerta por la que se elige método (típico en las
    // órdenes del bot, que nacen sin ninguno), así que necesita el mismo guard
    // que el checkout.
    if (finalPaymentMethod) {
      assertMethodEnabled(
        flowConfig?.paymentMethodsEnabled,
        finalPaymentMethod,
        "PAYMENT"
      );
    }
    if (finalFulfillmentMethod) {
      assertMethodEnabled(
        flowConfig?.fulfillmentMethodsEnabled,
        finalFulfillmentMethod,
        "FULFILLMENT"
      );
    }

    // Envío: se toca SOLO si algo del envío se tocó en ESTE review. Es lo que
    // protege a las órdenes viejas (deliveryFee null, de antes de esta
    // columna, o de mostrador/bot sin cargar): revisarlas por otro motivo
    // —cambiar cantidades, confirmar el pago— no les inventa un envío.
    const feeTouched = "deliveryFee" in data;
    const methodTouched = data.fulfillmentMethod !== undefined;
    const coordsTouched =
      data.addressLat !== undefined || data.addressLng !== undefined;
    let deliveryWarning = null;

    if (finalFulfillmentMethod === "PICKUP") {
      // Un retiro en el local no tiene envío que cobrar (CHECK en la DB): pisa
      // cualquier valor manual que haya venido junto con el cambio de método.
      data.deliveryFee = null;
    } else if (feeTouched) {
      // Gana el monto que cargó el admin — es el camino de mostrador y bot,
      // que no cotizan solos (assertDeliveryCoords los exime en el checkout).
      if (data.deliveryFee != null && data.deliveryFee < 0) {
        throw createError("El envío no puede ser negativo", "INVALID_DELIVERY_FEE", 400);
      }
    } else if ((methodTouched || coordsTouched) && flowConfig?.deliveryPricingEnabled) {
      const finalAddressLat =
        data.addressLat !== undefined ? data.addressLat : order.addressLat;
      const finalAddressLng =
        data.addressLng !== undefined ? data.addressLng : order.addressLng;

      try {
        const tiers = await loadDeliveryTiers(tx, tenantId, finalFulfillmentMethod);
        const fee = resolveDeliveryFee({
          fulfillmentMethod: finalFulfillmentMethod,
          addressLat: finalAddressLat,
          addressLng: finalAddressLng,
          config: flowConfig,
          tiers,
          itemsTotal: editedItemsTotal ?? roundMoney(order.total - (order.deliveryFee ?? 0)),
        });
        if (fee != null) data.deliveryFee = fee;
      } catch (err) {
        // Fuera de zona o sin escalones cargados: el review es la herramienta
        // con la que el admin ARREGLA un pedido, y voltearlo con un 400 acá lo
        // deja sin salida. Se deja el envío como estaba y se avisa en la
        // respuesta en vez de lanzar (ver modules/orders/orders.controller.js).
        if (["OUT_OF_DELIVERY_RANGE", "DELIVERY_PRICING_NOT_CONFIGURED"].includes(err.code)) {
          deliveryWarning = { code: err.code, message: err.message, details: err.details ?? null };
        } else {
          throw err;
        }
      }
    }

    if (editedItemsTotal != null || "deliveryFee" in data) {
      const itemsTotal =
        editedItemsTotal ?? roundMoney(order.total - (order.deliveryFee ?? 0));
      const finalFee = data.deliveryFee !== undefined ? data.deliveryFee : order.deliveryFee;
      data.total = roundMoney(itemsTotal + (finalFee ?? 0));

      if (order.requiresDeposit) {
        const pct = flowConfig?.depositPercentage ?? 50;
        data.depositAmount = roundMoney((data.total * pct) / 100);
      }
    }

    if (finalPaymentMethod === "MIXED" && data.cashAmount == null && data.transferAmount == null) {
      Object.assign(data, splitMixed(order, data.total ?? order.total));
      finalPaymentMethod = data.paymentMethod ?? finalPaymentMethod;
    }

    if (finalPaymentMethod === "MIXED") {
      const finalTotal = data.total ?? order.total;
      const finalCash = data.cashAmount ?? order.cashAmount;
      const finalTransfer = data.transferAmount ?? order.transferAmount;

      if (finalCash == null || finalTransfer == null) {
        throw createError(
          "El pago mixto necesita cashAmount y transferAmount",
          "PAYMENT_AMOUNTS_MISSING",
          400
        );
      }

      const suma = roundMoney(Number(finalCash) + Number(finalTransfer));
      if (suma !== roundMoney(finalTotal)) {
        const error = createError(
          "La suma de efectivo y transferencia debe igualar el total del pedido",
          "PAYMENT_AMOUNTS_MISMATCH",
          400
        );
        error.details = { total: roundMoney(finalTotal), suma };
        throw error;
      }
    } else if (finalPaymentMethod != null) {
      // Al salir de MIXED (ej. el cliente pagó todo en efectivo) los montos
      // viejos dejarían un desglose fantasma en la orden.
      if (order.cashAmount != null) data.cashAmount = null;
      if (order.transferAmount != null) data.transferAmount = null;
    }

    const result = { ...order, ...data };
    data.cashChangeFor = cashChangeFor(result, { typed: data.cashChangeFor });
    data.paymentStatus = derivePaymentStatus(result);

    const updated = await tx.order.update({
      where: { id: orderId },
      data,
      ...orderItemsInclude,
    });

    return { order: updated, deliveryWarning };
  });

  // No es un campo de `Order`: es un aviso de ESTE review (fuera de zona o sin
  // escalones cargados) para que el panel le muestre al admin por qué el
  // envío no se recalculó solo. Ver modules/orders/orders.controller.js.
  if (deliveryWarning) reviewed.deliveryWarning = deliveryWarning;

  return reviewed;
}

/**
 * La ubicación (coordenadas y link de Maps) es de la dirección que tenía la orden. Si
 * cambia una parte y las otras no vienen, las viejas se borran: el mapa y el WhatsApp
 * del cadete las prefieren al texto y lo mandarían al lugar anterior.
 */
function dropStaleLocation(order, data) {
  const sent = (key) => data[key] !== undefined;
  const differs = (key) => sent(key) && data[key] !== order[key];

  // Media coordenada no es una ubicación.
  if (data.addressLat === null || data.addressLng === null) {
    data.addressLat = null;
    data.addressLng = null;
  }

  const coordsSent = sent("addressLat");
  const newCoords =
    data.addressLat != null && (differs("addressLat") || differs("addressLng"));
  const newLink = data.addressMapsUrl != null && differs("addressMapsUrl");

  if (!coordsSent && (newLink || differs("addressText"))) {
    const coords = newLink ? coordsFromMapsUrl(data.addressMapsUrl) : null;
    data.addressLat = coords?.lat ?? null;
    data.addressLng = coords?.lng ?? null;
  }

  if (!sent("addressMapsUrl") && (newCoords || differs("addressText"))) {
    data.addressMapsUrl = null;
  }
}

/**
 * El desglose de una mixta cuando nadie mandó uno nuevo. La transferencia se conserva
 * porque el cliente pudo haberla hecho ya; la diferencia va al efectivo. Si no queda
 * efectivo que cobrar, dejó de ser mixta.
 */
function splitMixed(order, total) {
  if (order.transferAmount == null) return {};

  const transferAmount = roundMoney(Math.min(Number(order.transferAmount), total));
  const cashAmount = roundMoney(total - transferAmount);

  return cashAmount > MONEY_EPS
    ? { cashAmount, transferAmount }
    : { paymentMethod: "TRANSFER", cashAmount: null, transferAmount: null };
}

/**
 * Con cuánto paga, contra el efectivo que falta en la orden ya corregida. Lo que se
 * escribió en esta revisión se valida; lo que venía de antes y ya no sirve se borra,
 * para no frenar una corrección de cantidades por un dato que nadie tocó.
 */
function cashChangeFor(order, { typed }) {
  const amount = order.cashChangeFor;
  if (amount == null) return null;

  if (!["CASH", "MIXED"].includes(order.paymentMethod)) {
    if (typed == null) return null;
    throw createError(
      "«Con cuánto paga» solo aplica cuando se paga en efectivo",
      "CASH_CHANGE_NOT_APPLICABLE",
      400
    );
  }

  const expected = pendingByChannel(order).CASH;
  if (roundMoney(amount) >= expected) return amount;
  if (typed == null) return null;

  const error = createError(
    "El monto con el que abona no alcanza a cubrir la parte en efectivo",
    "CASH_CHANGE_TOO_LOW",
    400
  );
  error.details = { esperado: expected, abonaCon: roundMoney(amount) };
  throw error;
}
