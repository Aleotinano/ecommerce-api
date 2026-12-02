import { quoteForTenant } from "../../services/delivery/quote.js";
import { OrderModel } from "../../modules/orders/index.js";

export class StoreDeliveryController {
  // Sin auth obligatoria: el checkout de invitado tiene que poder cotizar
  // igual que uno logueado (modules/orders/store-orders.routes.js acepta el mismo tipo de checkout).
  //
  // El subtotal NUNCA viaja en el body: se lee del carrito real del dueño
  // resuelto (`resolveCartOwner`) y se pricea server-side con la misma
  // fórmula que usará el checkout (`OrderModel.previewCartTotal`). Aceptarlo
  // del cliente sería dejar que se autootorgue el envío gratis.
  static async quote(req, res, next) {
    try {
      const { lat, lng } = req.body;
      const itemsTotal = await OrderModel.previewCartTotal({
        tenantId: req.tenantId,
        cartOwner: req.cartOwner,
      });

      const result = await quoteForTenant({ tenantId: req.tenantId, lat, lng, itemsTotal });
      return res.json(result);
    } catch (error) {
      next(error);
    }
  }
}
