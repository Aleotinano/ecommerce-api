import { CartModel } from "./cart.service.js";
import { getProductPrice, resolveProductStock } from "../../shared/domain/price.js";
import { DEFAULT_SALE_UNIT, saleUnitLabel, saleUnitStep } from "../../shared/domain/sale-unit.js";
import { serviceBookingOf } from "../../shared/domain/service-booking.js";
import prisma from "../../shared/infra/prisma.js";
import { attachVariantColors } from "../catalog/categories/lib/attributes.js";
import { loadPrepTime } from "../orders/lib/prep-time.js";
import { priceCartItems } from "../orders/use-cases/preview.js";

// Solo lo monta /store/cart: `resolveCartOwner` deja el dueño (cliente o invitado).
function resolveOwner(req) {
  return req.cartOwner;
}

/**
 * Pricea el carrito con la misma función que el checkout. Si el checkout fallaría
 * (un producto que se desactivó, una selección de combo que ya no vale), el carrito
 * igual se muestra: sin total y con el motivo, para que el cliente lo vea antes de
 * confirmar y no después.
 */
async function priceForDisplay(tenantId, items) {
  if (items.length === 0) return { priced: { pricedItems: [], total: 0 }, checkoutError: null };
  try {
    return {
      // Con los turnos vencidos, igual que el checkout de la tienda.
      priced: await priceCartItems(tenantId, items, { rejectPastServices: true }),
      checkoutError: null,
    };
  } catch (error) {
    if (!error.statusCode || error.statusCode >= 500) throw error;
    return {
      priced: null,
      checkoutError: {
        code: error.code,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
    };
  }
}

// En qué unidad está expresada la `cantidad` que devuelven las respuestas cortas de
// confirmación. Mismo nombre que en el catálogo y que en las líneas de orden: un solo
// mapeo del lado del front. Sin esto el toast de "agregado" dice "3" para 3 kg.
function saleUnitOf(product) {
  const unit = product?.saleUnit ?? DEFAULT_SALE_UNIT;
  return {
    saleUnit: unit,
    saleUnitLabel: product?.saleUnitLabel ?? saleUnitLabel(unit),
    saleUnitStep: product?.saleUnitStep ?? saleUnitStep(unit),
  };
}

export class CartController {
  static async getCart(req, res, next) {
    try {
      const { userId, guestId } = resolveOwner(req);
      const cart = await CartModel.getCart({ tenantId: req.tenantId, userId, guestId });
      const { priced, checkoutError } = await priceForDisplay(req.tenantId, cart.items);
      const prepTime = priced?.pricedItems.length
        ? await loadPrepTime(
            prisma,
            req.tenantId,
            priced.pricedItems,
            await prisma.tenantConfig.findUnique({
              where: { tenantId: req.tenantId },
              select: { prepTimeValue: true, prepTimeUnit: true },
            })
          )
        : null;

      const colored = await attachVariantColors(
        req.tenantId,
        cart.items.map(({ product, variant }) => ({
          categoryId: product?.categoryId ?? null,
          variants: variant ? [variant] : [],
        }))
      );

      return res.json({
        message: "Tu carrito de compras",
        cart: {
          created: cart.createdAt,
          updated: cart.updatedAt,
        },
        // Lo mismo que va a cobrar el checkout. `null` si el checkout no pasaría:
        // el motivo viene en `checkoutError`.
        total: priced?.total ?? null,
        checkoutError,
        // En cuánto estaría listo. `null` = a algún producto le falta el dato.
        prepTime,
        products: cart.items.map((item, index) => {
          const line = priced?.pricedItems[index];
          const originalPrice = line?.originalPrice ?? getProductPrice(item.variant, item.product);

          return {
            product: item.product
              ? {
                  id: item.product.id,
                  name: item.product.name,
                  type: item.product.type,
                  img: item.product.img,
                  // En qué unidad está expresado el `quantity` de más abajo, y a qué se
                  // refiere `price`. Sin esto el carrito muestra "3" y "$18.000" para
                  // algo que se vende por kilo, que es otra cosa. `saleUnitLabel` lo
                  // computa la extensión de shared/infra/prisma.js.
                  saleUnit: item.product.saleUnit,
                  saleUnitLabel: item.product.saleUnitLabel,
                  saleUnitStep: item.product.saleUnitStep,
                }
              : null,
            variant: item.variant
              ? {
                  id: item.variant.id,
                  attributes: item.variant.attributes,
                  colors: colored[index].variants[0].colors,
                  sku: item.variant.sku,
                }
              : null,
            originalPrice,
            price: line?.price ?? originalPrice,
            // `promo` es la clave que lee el front.
            promo: line?.discountTier ?? null,
            stock: resolveProductStock(item.product, item.variant),
            img: item.variant?.img ?? item.product?.img ?? null,
            quantity: item.quantity,
            comboSelection: item.comboSelection ?? null,
            // Turno de una línea de SERVICIO (`{ date, time, recipientName }`), null en
            // las demás.
            service: serviceBookingOf(item),
          };
        }),
      });
    } catch (error) {
      next(error);
    }
  }

  static async addCombo(req, res, next) {
    try {
      const { userId, guestId } = resolveOwner(req);
      const productId = req.params.productId;
      const { selection } = req.body;

      const cartItem = await CartModel.addCombo({
        tenantId: req.tenantId,
        userId,
        guestId,
        comboProductId: productId,
        selection,
      });

      return res.status(201).json({
        message: "Combo agregado al carrito",
        data: {
          producto: cartItem.product?.name,
          productId: cartItem.productId,
          cantidad: cartItem.quantity,
          ...saleUnitOf(cartItem.product),
          seleccion: cartItem.comboSelection,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  static async add(req, res, next) {
    try {
      const { userId, guestId } = resolveOwner(req);
      const productId = req.params.productId;
      const { variantId, service } = req.body ?? {};

      const cartItem = await CartModel.add({
        tenantId: req.tenantId,
        userId,
        guestId,
        productId,
        variantId,
        service,
      });

      const stock = resolveProductStock(cartItem.product, cartItem.variant);

      return res.status(201).json({
        message: "Producto agregado al carrito",
        data: {
          producto: cartItem.product?.name,
          variant: cartItem.variant
            ? {
                id: cartItem.variant.id,
                attributes: cartItem.variant.attributes,
                sku: cartItem.variant.sku,
              }
            : null,
          cantidad: cartItem.quantity,
          ...saleUnitOf(cartItem.product),
          stockRestante: stock != null ? stock - cartItem.quantity : null,
          service: serviceBookingOf(cartItem),
        },
      });
    } catch (error) {
      next(error);
    }
  }

  static async remove(req, res, next) {
    try {
      const { userId, guestId } = resolveOwner(req);
      const productId = req.params.productId;
      const { variantId } = req.body ?? {};

      const result = await CartModel.remove({
        tenantId: req.tenantId,
        userId,
        guestId,
        productId,
        variantId,
      });

      if (result.deleted) {
        return res.json({ message: "Producto eliminado del carrito" });
      }

      return res.json({
        message: "Cantidad reducida en 1",
        cantidadRestante: result.cartItem.quantity,
        ...saleUnitOf(result.cartItem.product),
      });
    } catch (error) {
      next(error);
    }
  }

  // Fija la cantidad de una línea. Ver `CartModel.setQuantity`: es el verbo que usa un
  // input numérico, y el único que sirve para un producto que se vende por peso.
  static async setQuantity(req, res, next) {
    try {
      const { userId, guestId } = resolveOwner(req);
      const productId = req.params.productId;
      const { variantId, quantity } = req.body ?? {};

      const result = await CartModel.setQuantity({
        tenantId: req.tenantId,
        userId,
        guestId,
        productId,
        variantId,
        quantity,
      });

      if (result.deleted) {
        return res.json({ message: "Producto eliminado del carrito" });
      }

      return res.json({
        message: "Cantidad actualizada",
        cantidad: result.cartItem.quantity,
        ...saleUnitOf(result.cartItem.product),
      });
    } catch (error) {
      next(error);
    }
  }

  static async clear(req, res, next) {
    try {
      const { userId, guestId } = resolveOwner(req);
      const result = await CartModel.clear({ tenantId: req.tenantId, userId, guestId });

      return res.json({
        message: "Carrito vaciado completamente",
        productosEliminados: result.count,
      });
    } catch (error) {
      next(error);
    }
  }
}
