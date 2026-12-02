/**
 * Existe para la cotización de envío del storefront
 * (`modules/shipping/store-shipping.controller.js`), que necesita el mismo número que va a
 * usar el checkout un minuto después — `deliveryFreeFrom` se compara contra la mercadería, no contra un carrito
 * recontado con otra fórmula.
 *
 * Reusa `priceItems` (el único lugar del repo donde se decide cuánto sale cada
 * cosa) en vez de sumar `cart.items` a mano: así una promo activa, un combo o
 * un precio que cambió hace un minuto se reflejan igual acá que en el POST que
 * confirma el pedido.
 */
import prisma from "../../../shared/infra/prisma.js";
import { priceItems } from "../internal/pricing.js";
import { serviceBookingOf } from "../../../shared/domain/service-booking.js";

/**
 * Pricea las líneas de un carrito con `priceItems`. Lo usan la cotización de envío
 * y `GET /store/cart`, que muestra exactamente lo que el checkout va a cobrar.
 */
export function priceCartItems(tenantId, cartItems, { rejectPastServices = false } = {}) {
  return priceItems(
    prisma,
    tenantId,
    cartItems.map((item) => ({
      productId: item.productId,
      variantId: item.variantId ?? undefined,
      quantity: item.quantity,
      comboSelection: item.comboSelection ?? undefined,
      service: serviceBookingOf(item) ?? undefined,
    })),
    { checkStock: false, rejectPastServices }
  );
}

export async function previewCartTotal({ tenantId, cartOwner }) {
  const ownerId = cartOwner?.userId ?? null;
  const guestId = cartOwner?.guestId ?? null;
  const isGuest = ownerId == null;

  // Mismo corte que en `create.js`: sin guestId no hay carrito de invitado que
  // buscar, y no tiene sentido pegarle a la DB con un `guestId: null` que
  // matchearía el de cualquier otro invitado.
  if (isGuest && !guestId) return 0;

  const cart = await prisma.cart.findFirst({
    where: isGuest ? { guestId, tenantId } : { userId: ownerId, tenantId },
    include: { items: true },
  });

  if (!cart || cart.items.length === 0) return 0;

  // Sin chequeo de stock: es una cotización de lectura, no puede fallar por un
  // producto que se agotó hace un minuto — eso lo va a frenar el checkout real.
  const { total } = await priceCartItems(tenantId, cart.items);

  return total;
}
