import { DeliveryTierModel } from "../services/delivery/tiers.js";
import { quoteForTenant } from "../services/delivery/quote.js";

export class DeliveryController {
  static async getTiers(req, res, next) {
    try {
      const tiers = await DeliveryTierModel.get({ tenantId: req.tenantId });
      return res.json(tiers);
    } catch (error) {
      next(error);
    }
  }

  static async replaceTiers(req, res, next) {
    try {
      const tiers = await DeliveryTierModel.replace({
        tenantId: req.tenantId,
        tiers: req.body.tiers,
      });
      return res.json({ message: "Escalones de envío actualizados", tiers });
    } catch (error) {
      next(error);
    }
  }

  // Cotización de mostrador/review: a diferencia de la del storefront, acepta
  // `itemsTotal` en el body porque todavía no hay una orden de la que leerlo
  // (o el admin quiere ver el precio antes de terminar de cargarla).
  static async quote(req, res, next) {
    try {
      const { lat, lng, itemsTotal } = req.body;
      const result = await quoteForTenant({
        tenantId: req.tenantId,
        lat,
        lng,
        itemsTotal: itemsTotal ?? null,
      });
      return res.json(result);
    } catch (error) {
      next(error);
    }
  }
}
