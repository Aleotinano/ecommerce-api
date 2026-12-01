import prisma from "../lib/prisma.js";
import { CartModel } from "../services/cart.js";
import { getProductPrice, resolveProductStock } from "../helpers/price.js";
import { DEFAULT_SALE_UNIT, saleUnitLabel, saleUnitStep } from "../helpers/sale-unit.js";
import { getDiscountTiersByProduct, pickDiscountTier, applyDiscountTier } from "../services/discounts.js";
import { serviceBookingOf } from "../helpers/service-booking.js";

// Este controller es compartido por /cart (admin, exige login vía verifyToken, sin
// req.cartOwner) y /store/cart (storefront, admite guest vía resolveCartOwner). El
// fallback cubre el caso admin, siempre con userId.
function resolveOwner(req) {
  return req.cartOwner ?? { userId: req.user.id, guestId: null };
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

export class cartController {
  static async getCart(req, res, next) {
    try {
      const { userId, guestId } = resolveOwner(req);
      const cart = await CartModel.getCart({ tenantId: req.tenantId, userId, guestId });

      // Cantidad total por producto (sumando todas sus variantes en el carrito),
      // para resolver el escalón de descuento que corresponde a cada línea — ver
      // services/discounts.js.
      const qtyByProduct = new Map();
      for (const item of cart.items) {
        if (item.product?.type !== "PRODUCTO") continue;
        qtyByProduct.set(
          item.productId,
          (qtyByProduct.get(item.productId) ?? 0) + item.quantity
        );
      }
      const discountTiersByProduct = qtyByProduct.size
        ? await getDiscountTiersByProduct(prisma, req.tenantId, [...qtyByProduct.keys()])
        : new Map();

      return res.json({
        message: "Tu carrito de compras",
        cart: {
          created: cart.createdAt,
          updated: cart.updatedAt,
        },
        products: cart.items.map((item) => {
          const originalPrice = getProductPrice(item.variant, item.product);
          const tiers =
            item.product?.type === "PRODUCTO" ? discountTiersByProduct.get(item.productId) : null;
          const tier = tiers ? pickDiscountTier(tiers, qtyByProduct.get(item.productId)) : null;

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
                  // computa la extensión de lib/prisma.js.
                  saleUnit: item.product.saleUnit,
                  saleUnitLabel: item.product.saleUnitLabel,
                  saleUnitStep: item.product.saleUnitStep,
                }
              : null,
            variant: item.variant
              ? {
                  id: item.variant.id,
                  attributes: item.variant.attributes,
                  sku: item.variant.sku,
                }
              : null,
            originalPrice,
            price: tier ? applyDiscountTier(originalPrice, tier) : originalPrice,
            // `promo` es la clave que lee el front.
            promo: tier ? { minQty: tier.minQty, discountPercentage: tier.discountPercentage } : null,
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
