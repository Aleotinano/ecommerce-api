/**
 * Checkout: la orden que nace de un carrito (tienda) o de líneas cargadas a mano
 * (mostrador del admin). El borrador del bot de WhatsApp está en `create-draft.js`.
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { roundMoney } from "../../../shared/domain/price.js";
import {
  generateOrderTrackingToken,
} from "../../../shared/utils/tokens.js";
import { expectedByChannel } from "../lib/state.js";
import { orderItemsInclude } from "../lib/query.js";
import { priceItems, insertOrderItems } from "../lib/pricing.js";
import { serviceBookingOf } from "../../../shared/domain/service-booking.js";
import { loadPrepTime } from "../lib/prep-time.js";
import { assertMethodEnabled, resolveContactPhone } from "../lib/guards.js";
import {
  DELIVERY_CONFIG_SELECT,
  loadDeliveryRules,
  assertDeliveryCoords,
  resolveDelivery,
} from "../lib/delivery-fee.js";

/**
 * Checkout: convierte el carrito del usuario —o las líneas que le pasen— en una
 * orden NEW.
 *
 * **Dos fuentes de líneas, un solo precio.** En el checkout de la tienda los items
 * NO los manda el cliente: se leen del carrito del server. El mostrador del admin,
 * en cambio, arma la venta en el momento y no tiene carrito que convertir, así que
 * pasa sus líneas por `items`. Las dos fuentes desembocan en el mismo `priceItems`,
 * que es quien decide cuánto sale cada cosa: por `items` viajan qué y cuántos, nunca
 * a cuánto.
 *
 * @param {object} p
 * @param {number|null} [p.userId] atajo para el caso logueado; equivale a
 *   `cartOwner: { userId, guestId: null }`. Lo usan los tests y los scripts.
 * @param {number|null} [p.actorId] quién REGISTRA la venta, distinto de quién la
 *   compra: en el mostrador es el operador, y la orden no es suya. Es lo único
 *   que queda de él —en la fila "Pedido creado" del historial— ahora que la venta
 *   de mostrador nace sin dueño.
 * @param {{ userId: number|null, guestId: string|null }} [p.cartOwner] dueño del
 *   carrito a convertir. Con `userId` es un cliente logueado; con `guestId` es
 *   un invitado (cookie httpOnly, mismo par que usa el carrito). La orden que
 *   sale de un carrito de invitado queda con `userId: null` — la columna lo
 *   admite desde siempre, igual que los drafts del bot. Se ignora si vienen `items`.
 * @param {Array} [p.items] líneas explícitas, `[{ productId, variantId?, quantity,
 *   note?, comboSelection? }]`. Cuando vienen, el carrito no se lee **ni se vacía**:
 *   el del admin es el suyo propio y no tiene nada que ver con lo que acaba de
 *   vender. Solo las honra la ruta de admin (ver OrderController.create).
 * @param {string} [p.origin="ADMIN"] procedencia de la orden. Las que llegan
 *   por `/store/orders` son "STORE" y quedan sujetas al guard de revisión
 *   (ver updateOrderStatus); las que carga un admin a mano son "ADMIN".
 * @param {string|null} [p.contactPhone] tal cual lo tipeó la persona; se
 *   normaliza acá contra la característica del tenant. Obligatorio si es un
 *   invitado, igual que `contactName`.
 */
export async function create({
  tenantId,
  userId,
  cartOwner,
  actorId = null,
  items,
  origin = "ADMIN",
  fulfillmentMethod,
  addressText,
  addressLat,
  addressLng,
  addressDetails,
  addressMapsUrl,
  paymentMethod,
  paymentNote,
  cashAmount,
  transferAmount,
  cashChangeFor,
  contactPhone,
  contactName,
}) {
  // `cartOwner` gana; `userId` suelto queda como atajo retrocompatible.
  const owner = cartOwner ?? { userId: userId ?? null, guestId: null };
  const ownerId = owner.userId ?? null;
  const guestId = owner.guestId ?? null;
  const isGuest = ownerId == null;

  // Con líneas explícitas no hay carrito en juego: ni se busca ni se vacía después.
  const hasExplicitItems = Array.isArray(items) && items.length > 0;

  // Mismo par de dueños que resuelve el carrito (modules/cart/guest-cart.middleware.js): con
  // sesión se busca por userId, sin sesión por el guestId de la cookie.
  //
  // El corte por `guestId` vacío NO es defensivo de más: los carritos de los
  // usuarios logueados tienen `guestId: null`, así que un `where: { guestId: null }`
  // matchearía el carrito de cualquier otro cliente. `resolveCartOwner` siempre
  // emite la cookie, pero esto no puede depender de que el middleware corra.
  const cart =
    hasExplicitItems || (isGuest && !guestId)
      ? null
      : await prisma.cart.findFirst({
          where: isGuest
            ? { guestId, tenantId }
            : { userId: ownerId, tenantId },
          include: { items: true },
        });

  // "El carrito está vacío" cubre también el pedido sin líneas: para quien llama es
  // el mismo hecho —no hay nada que cobrar— y Zod ya rechaza un `items: []`.
  if (!hasExplicitItems && (!cart || cart.items.length === 0)) {
    throw createError("El carrito está vacío", "EMPTY_CART", 400);
  }

  // Contacto: se resuelve ANTES de abrir la transacción para que un teléfono
  // faltante o ilegible corte el checkout sin haber tocado stock ni carrito.
  const [config, user, deliveryRules] = await Promise.all([
    prisma.tenantConfig.findUnique({
      where: { tenantId },
      select: {
        customerPhoneMode: true,
        customerPhoneCountry: true,
        customerPhoneArea: true,
        // Flujo de venta del tenant: si vende, qué métodos acepta y si cobra
        // seña. Viaja en este mismo round-trip, que ya existía para el teléfono.
        storeMode: true,
        paymentMethodsEnabled: true,
        fulfillmentMethodsEnabled: true,
        depositEnabled: true,
        depositPercentage: true,
        prepTimeValue: true,
        prepTimeUnit: true,
        mercadoPagoUserId: true,
        mercadoPagoCheckoutEnabled: true,
        // Envío por escalones de distancia. Mismo round-trip, sin query nueva.
        ...DELIVERY_CONFIG_SELECT,
      },
    }),
    // Sin usuario no hay a quién buscar: `findUnique({ where: { id: undefined } })`
    // revienta en Prisma.
    isGuest
      ? null
      : prisma.user.findUnique({
          where: { id: ownerId },
          select: { phone: true, username: true },
        }),
    // Solo si hace falta: un PICKUP no tiene nada que cotizar.
    loadDeliveryRules(prisma, tenantId, fulfillmentMethod),
  ]);

  const { phone: resolvedPhone, saveToUser } = resolveContactPhone({
    typed: contactPhone,
    stored: user?.phone ?? null,
    config,
    enforce: origin === "STORE",
    // Sin cuenta el teléfono es el único contacto que queda, pero eso vale para
    // el cliente que compra solo: al mostrador —que también entra sin dueño— hay
    // que dejarlo vender aunque no tenga el número a mano.
    require: origin === "STORE" && isGuest,
  });

  const resolvedName =
    (typeof contactName === "string" && contactName.trim()) ||
    user?.username ||
    null;

  // El logueado tiene el username de respaldo; el invitado no tiene nada, y una
  // orden sin nombre no se puede ni buscar ni entregar. El mostrador queda
  // afuera por lo mismo que el teléfono: frenarle la venta por un campo que su
  // pantalla todavía no pide sería peor que una orden sin nombre.
  if (origin === "STORE" && isGuest && !resolvedName) {
    throw createError(
      "Hace falta un nombre para confirmar el pedido",
      "CONTACT_NAME_REQUIRED",
      400
    );
  }

  // Antes de la transacción a propósito: un método no habilitado tiene que
  // cortar el checkout sin haber tocado stock ni vaciado el carrito.
  //
  // La tienda que no vende corta primero: es más fuerte que cualquier método
  // habilitado. Solo aplica al pedido del CLIENTE (`STORE`) — en modo carta el
  // pedido se cierra por fuera, así que el mostrador (`ADMIN`) y los borradores
  // del bot siguen naciendo igual. La primera llave está en
  // `modules/storefront/store-mode.middleware.js`, montada en la ruta; esta es la que protege de la
  // próxima ruta que monte este service sin acordarse de aquélla.
  if (origin === "STORE" && config?.storeMode === "MENU") {
    throw createError(
      "Esta tienda no vende online: su catálogo es una carta",
      "STORE_MODE_MENU",
      404
    );
  }

  // Mercado Pago no está en `paymentMethodsEnabled`: lo habilita el comercio desde su
  // panel, con la cuenta conectada. Sin cuenta no hay a dónde cobrar.
  if (paymentMethod === "MERCADOPAGO") {
    if (!config?.mercadoPagoUserId) {
      throw createError(
        "Esta tienda no tiene Mercado Pago conectado",
        "MERCADOPAGO_ACCOUNT_NOT_CONNECTED",
        409
      );
    }
    if (!config.mercadoPagoCheckoutEnabled) {
      throw createError(
        "El método de pago no está habilitado para esta tienda",
        "PAYMENT_METHOD_NOT_ENABLED",
        400
      );
    }
  } else {
    assertMethodEnabled(config?.paymentMethodsEnabled, paymentMethod, "PAYMENT");
  }
  assertMethodEnabled(
    config?.fulfillmentMethodsEnabled,
    fulfillmentMethod,
    "FULFILLMENT"
  );

  // Coordenadas obligatorias solo para el pedido del cliente (ver
  // assertDeliveryCoords): el mostrador y el bot cotizan a mano en la revisión.
  assertDeliveryCoords({ origin, fulfillmentMethod, addressLat, addressLng, config });

  // Pre-chequeo de zona SIN el total todavía: "fuera de zona" no depende de
  // cuánto compró, y tiene que cortar el checkout antes de tocar stock o vaciar
  // el carrito. La elección de escalón no depende de `itemsTotal`, así que si
  // esto no lanza, el cálculo de abajo (ya con el subtotal real) tampoco lo hará.
  const deliveryQuery = {
    fulfillmentMethod,
    addressLat,
    addressLng,
    config,
    rules: deliveryRules,
    blocking: origin === "STORE",
  };
  resolveDelivery(deliveryQuery);

  // La seña del tenant se respeta también en el checkout web. Antes solo la
  // resolvían `createDraft` (bot) y `reviewOrder`, así que una orden creada por
  // `/store/orders` salía con `requiresDeposit: false` aunque el tenant cobrara
  // seña, y esquivaba el guard `DEPOSIT_NOT_CONFIRMED` del motor.
  const requiresDeposit = config?.depositEnabled ?? false;
  const depositPercentage = config?.depositPercentage ?? 50;

  return prisma.$transaction(async (tx) => {
    // Primero, para tomar el lock de las líneas: con dos «Confirmar» seguidos los dos
    // requests leyeron el mismo carrito, y el segundo espera acá a que el primero
    // termine y encuentra las líneas ya borradas. Sin esto salían dos pedidos.
    if (cart) {
      const { count } = await tx.cartItem.deleteMany({
        where: { cartId: cart.id, id: { in: cart.items.map((item) => item.id) } },
      });
      if (count !== cart.items.length) {
        throw createError(
          "Tu carrito cambió o el pedido ya se confirmó: revisalo antes de volver a confirmar",
          "CART_CHANGED",
          409
        );
      }
    }

    const { pricedItems, total: itemsTotal } = await priceItems(
      tx,
      tenantId,
      hasExplicitItems
        ? items.map((item) => ({
            productId: item.productId,
            variantId: item.variantId ?? undefined,
            quantity: item.quantity,
            note: item.note ?? undefined,
            comboSelection: item.comboSelection ?? undefined,
            service: item.service ?? undefined,
          }))
        : cart.items.map((item) => ({
            productId: item.productId,
            variantId: item.variantId ?? undefined,
            quantity: item.quantity,
            comboSelection: item.comboSelection ?? undefined,
            service: serviceBookingOf(item) ?? undefined,
          })),
      { rejectPastServices: origin === "STORE" }
    );

    // Ahora sí con el subtotal real: es lo único que le faltaba al pre-chequeo
    // de arriba para decidir si aplica `deliveryFreeFrom`. `total` pasa a ser
    // mercadería + envío — es lo que el cliente paga, y todo el motor de caja
    // de acá abajo (MIXED, `cashChangeFor`, la seña) deriva de esta variable.
    const delivery = resolveDelivery({ ...deliveryQuery, itemsTotal });
    const deliveryFee = delivery.fee;
    const total = roundMoney(itemsTotal + (deliveryFee ?? 0));

    // El desglose del pago mixto se valida contra el total que acabamos de
    // calcular, no contra uno que mande el cliente. Zod ya garantizó que
    // ambos montos estén presentes y sean > 0 si el método es MIXED.
    if (paymentMethod === "MIXED") {
      const suma = roundMoney(Number(cashAmount) + Number(transferAmount));
      if (suma !== roundMoney(total)) {
        const error = createError(
          "La suma de efectivo y transferencia debe igualar el total del pedido",
          "PAYMENT_AMOUNTS_MISMATCH",
          400
        );
        error.details = { total: roundMoney(total), suma };
        throw error;
      }
    }

    // "Abona con $20.000": tiene que alcanzar para lo que se va a pagar en
    // efectivo. Un monto menor no es un vuelto chico, es un dato mal cargado —y el
    // panel terminaría mostrando "vuelto $0" sobre una orden que en realidad no
    // cierra. Se compara contra lo que espera el motor por la vía CASH (el total si
    // el pago es en efectivo, el desglose si es mixto), no contra una fórmula
    // repetida acá.
    if (cashChangeFor != null) {
      const esperado = expectedByChannel({ paymentMethod, total, cashAmount }).CASH;

      if (roundMoney(Number(cashChangeFor)) < roundMoney(esperado)) {
        const error = createError(
          "El monto con el que abona no alcanza a cubrir la parte en efectivo",
          "CASH_CHANGE_TOO_LOW",
          400
        );
        error.details = { esperado: roundMoney(esperado), abonaCon: roundMoney(Number(cashChangeFor)) };
        throw error;
      }
    }

    // Credencial de seguimiento, solo para las órdenes de la tienda: es lo
    // único con lo que un invitado puede volver a ver su pedido, y una venta de
    // mostrador o un draft del bot no tienen a quién entregarle un link. Se
    // persiste el hash; el token en claro sale una sola vez, más abajo.
    const tracking = origin === "STORE" ? generateOrderTrackingToken() : null;

    const prepTime = await loadPrepTime(tx, tenantId, pricedItems, config);

    const order = await tx.order.create({
      data: {
        tenantId,
        userId: ownerId,
        trackingTokenHash: tracking?.tokenHash ?? null,
        total,
        status: "NEW",
        origin,
        fulfillmentMethod,
        addressText,
        addressLat,
        addressLng,
        addressDetails,
        addressMapsUrl,
        deliveryFee,
        deliveryZoneName: delivery.zoneName,
        paymentMethod,
        paymentNote,
        cashAmount,
        transferAmount,
        cashChangeFor,
        // Snapshot histórico, mismo criterio que las columnas addressX: si el
        // cliente después cambia su teléfono, esta orden conserva el que dio
        // cuando la hizo.
        contactPhone: resolvedPhone,
        contactName: resolvedName,
        prepTimeValue: prepTime?.value ?? null,
        prepTimeUnit: prepTime?.unit ?? null,
        // Snapshot pactado, igual que en `createDraft`: no se recalcula después
        // desde TenantConfig, así que cambiar el porcentaje no altera órdenes ya
        // tomadas.
        requiresDeposit,
        depositAmount: requiresDeposit
          ? roundMoney((total * depositPercentage) / 100)
          : null,
      },
    });

    // Se le guarda al cliente el teléfono que acaba de dar, para que el
    // próximo checkout venga prellenado. Solo si no tenía: el número por
    // pedido no pisa el de la cuenta. El invitado no tiene cuenta donde
    // guardarlo (y `saveToUser` le da true, porque nunca tuvo un `stored`).
    if (!isGuest && saveToUser && resolvedPhone) {
      await tx.user.update({
        where: { id: ownerId },
        data: { phone: resolvedPhone },
      });
    }

    await insertOrderItems(tx, order.id, pricedItems);

    await tx.orderStatusHistory.create({
      data: {
        orderId: order.id,
        fromStatus: null,
        toStatus: "NEW",
        note: "Pedido creado",
        // El operador primero: en el mostrador es el único usuario real de la
        // fila, porque la orden ya no cuelga de su cuenta. null si la cargó un
        // invitado — la columna lo admite y el "quién" queda en
        // contactName/contactPhone.
        changedById: actorId ?? ownerId,
      },
    });

    // El config del tenant viene en el mismo round-trip: el controller lo
    // necesita para armar el deep-link de WhatsApp (modules/orders/lib/whatsapp-link.js).
    const created = await tx.order.findFirst({
      where: { id: order.id },
      include: {
        ...orderItemsInclude.include,
        tenant: {
          select: {
            config: {
              select: {
                currency: true,
                socialWhatsapp: true,
                contactPhone: true,
              },
            },
          },
        },
      },
    });

    // El token en claro va PEGADO a la orden y no en la fila: la columna
    // guarda el hash. Es la única vez que existe —no se puede recuperar
    // después— y por eso viaja hasta el controller de esta forma, en vez de
    // cambiarle la firma de retorno a `create`, que comparten la ruta de
    // tienda y la de admin.
    return {
      ...created,
      ...(tracking && { trackingToken: tracking.token }),
      ...(delivery.warning && { deliveryWarning: delivery.warning }),
    };
  });
}
