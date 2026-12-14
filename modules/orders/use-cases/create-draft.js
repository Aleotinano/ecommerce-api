/**
 * La orden borrador que propone el bot de WhatsApp. Vive aparte del checkout
 * porque no comparte casi nada con él: no hay carrito, ni sesión, ni métodos de
 * pago/entrega elegidos — solo items ya resueltos y todo lo monetario decidido
 * server-side.
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";
import { orderItemsInclude } from "../lib/query.js";
import { priceItems, insertOrderItems } from "../lib/pricing.js";
import { assertMethodEnabled } from "../lib/guards.js";

/**
 * Lo que el bot puede pactar por chat. MIXED necesita el desglose y MERCADOPAGO
 * un link de pago: los dos los arregla una persona en la revisión.
 */
export const BOT_PAYMENT_METHODS = ["CASH", "TRANSFER"];
export const BOT_FULFILLMENT_METHODS = ["PICKUP", "DELIVERY"];

/**
 * Creación de orden BORRADOR por el bot de WhatsApp. Origen BOT, sin revisar.
 * El bot solo propone `items` ya resueltos a `{ productId, variantId?, quantity,
 * note? }`; acá el server valida catálogo/precio y resuelve TODO lo monetario y
 * la seña. El bot nunca toca `paymentStatus`, `depositAmount` ni `tenantId`.
 *
 * @param {object} p
 * @param {number} p.tenantId        resuelto del phone_number_id, nunca del LLM
 * @param {Array}  p.items           `[{ productId, variantId?, quantity, note? }]`
 * @param {string|null} [p.contactPhone]   wa_id del cliente
 * @param {string|null} [p.contactName]
 * @param {string|null} [p.creationContext] snapshot de la conversación
 * @param {string|null} [p.fulfillmentMethod] PICKUP | DELIVERY, el que eligió el cliente
 * @param {string|null} [p.addressText]       obligatoria con DELIVERY
 * @param {string|null} [p.paymentMethod]     CASH | TRANSFER
 *
 * Sin costo de envío: el bot tiene la dirección en texto, sin coordenadas, así
 * que no hay nada que cotizar — `deliveryFee` queda `null` y lo carga el admin a
 * mano en `reviewOrder`. Es el mismo caso que la venta de mostrador (ver
 * `assertDeliveryCoords`, que exime a BOT y ADMIN de mandar coordenadas).
 */
export async function createDraft({
  tenantId,
  items,
  contactPhone = null,
  contactName = null,
  creationContext = null,
  fulfillmentMethod = null,
  addressText = null,
  paymentMethod = null,
}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw createError("La orden no tiene items", "EMPTY_ORDER", 400);
  }
  if (paymentMethod && !BOT_PAYMENT_METHODS.includes(paymentMethod)) {
    throw createError("El bot no puede pactar ese método de pago", "PAYMENT_METHOD_NOT_ENABLED", 400);
  }
  if (fulfillmentMethod && !BOT_FULFILLMENT_METHODS.includes(fulfillmentMethod)) {
    throw createError("La forma de entrega no está habilitada para esta tienda", "FULFILLMENT_METHOD_NOT_ENABLED", 400);
  }
  const address = typeof addressText === "string" ? addressText.trim() : "";
  if (fulfillmentMethod === "DELIVERY" && !address) {
    throw createError("Falta la dirección de entrega", "ADDRESS_MISSING", 400);
  }

  const mergedItems = mergeItems(items);

  const config = await prisma.tenantConfig.findUnique({
    where: { tenantId },
    select: {
      depositEnabled: true,
      depositPercentage: true,
      paymentMethodsEnabled: true,
      fulfillmentMethodsEnabled: true,
    },
  });
  if (paymentMethod) {
    assertMethodEnabled(config?.paymentMethodsEnabled, paymentMethod, "PAYMENT");
  }
  if (fulfillmentMethod) {
    assertMethodEnabled(config?.fulfillmentMethodsEnabled, fulfillmentMethod, "FULFILLMENT");
  }

  return prisma.$transaction(async (tx) => {
    const { pricedItems, total, requiresDeposit, depositAmount } = await priceDraft(
      tx,
      tenantId,
      mergedItems,
      config
    );

    const order = await tx.order.create({
      data: {
        tenantId,
        userId: null,
        origin: "BOT",
        status: "NEW",
        paymentStatus: "PENDING",
        total,
        contactPhone,
        contactName,
        fulfillmentMethod,
        addressText: fulfillmentMethod === "DELIVERY" ? address : null,
        paymentMethod,
        requiresDeposit,
        depositAmount,
        creationContext,
      },
    });

    await insertOrderItems(tx, order.id, pricedItems);

    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        fromStatus: null,
        toStatus: "NEW",
        note: "Pedido creado por el bot",
        changedById: null,
      },
    });

    return tx.order.findFirst({ where: { id: order.id }, ...orderItemsInclude });
  });
}

/**
 * Merge de items repetidos por producto+variante+nota: el bot podría proponer
 * el mismo producto en dos renglones. Solo se suma la cantidad si la nota
 * coincide (normalizada) — dos líneas con observaciones distintas (ej.
 * "sin nueces" vs "dedicatoria: Juan") deben quedar como filas separadas.
 */
function mergeItems(items) {
  const normalizeNote = (note) => (note ?? "").trim();
  const mergedMap = new Map();
  for (const it of items) {
    const note = normalizeNote(it.note);
    const key = `${it.productId}::${it.variantId ?? ""}::${note}`;
    const existing = mergedMap.get(key);
    mergedMap.set(key, {
      productId: it.productId,
      variantId: it.variantId ?? undefined,
      note: note || null,
      quantity: (existing?.quantity ?? 0) + it.quantity,
    });
  }
  return [...mergedMap.values()];
}

/** Precio, total y seña del borrador: lo mismo para el resumen que para la orden. */
async function priceDraft(tx, tenantId, items, config) {
  const { pricedItems, total } = await priceItems(tx, tenantId, items, { checkStock: false });
  const requiresDeposit = config?.depositEnabled ?? false;
  const depositAmount = requiresDeposit
    ? roundMoney((total * (config?.depositPercentage ?? 50)) / 100)
    : null;
  return { pricedItems, total, requiresDeposit, depositAmount };
}

/**
 * El resumen que el bot le muestra al cliente antes de confirmar: las mismas
 * cuentas que `createDraft`, sin escribir nada. Sin esto el bot no puede decir
 * el total, porque el descuento por cantidad lo decide `priceItems`.
 */
export async function previewDraft({ tenantId, items }) {
  if (!Array.isArray(items) || items.length === 0) {
    throw createError("La orden no tiene items", "EMPTY_ORDER", 400);
  }
  const config = await prisma.tenantConfig.findUnique({
    where: { tenantId },
    select: { depositEnabled: true, depositPercentage: true },
  });
  return priceDraft(prisma, tenantId, mergeItems(items), config);
}
