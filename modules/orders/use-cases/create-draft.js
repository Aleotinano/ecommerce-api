/**
 * La orden borrador que propone el bot de WhatsApp. Vive aparte del checkout
 * porque no comparte casi nada con él: no hay carrito, ni sesión, ni métodos de
 * pago/entrega elegidos — solo items ya resueltos y todo lo monetario decidido
 * server-side.
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";
import { orderItemsInclude } from "../internal/query.js";
import { priceItems, insertOrderItems } from "../internal/pricing.js";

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
 *
 * Sin envío: el draft nace sin `fulfillmentMethod` ni dirección (el bot no las
 * pide), así que no hay nada que cotizar — `deliveryFee` queda `null` y, si
 * corresponde, lo carga el admin a mano en `reviewOrder` junto con el resto
 * de la entrega. No es un olvido: es el mismo caso que la venta de mostrador
 * (ver `assertDeliveryCoords`, que exime a BOT y ADMIN de mandar coordenadas).
 */
export async function createDraft({
  tenantId,
  items,
  contactPhone = null,
  contactName = null,
  creationContext = null,
}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw createError("La orden no tiene items", "EMPTY_ORDER", 400);
  }

  // Merge de items repetidos por producto+variante+nota: el bot podría proponer
  // el mismo producto en dos renglones. Solo se suma la cantidad si la nota
  // coincide (normalizada) — dos líneas con observaciones distintas (ej.
  // "sin nueces" vs "dedicatoria: Juan") deben quedar como filas separadas.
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
  const mergedItems = [...mergedMap.values()];

  const config = await prisma.tenantConfig.findUnique({
    where: { tenantId },
    select: { depositEnabled: true, depositPercentage: true },
  });
  const requiresDeposit = config?.depositEnabled ?? false;
  const depositPercentage = config?.depositPercentage ?? 50;

  return prisma.$transaction(async (tx) => {
    const { pricedItems, total } = await priceItems(
      tx,
      tenantId,
      mergedItems,
      { checkStock: false }
    );

    const depositAmount = requiresDeposit
      ? roundMoney((total * depositPercentage) / 100)
      : null;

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
