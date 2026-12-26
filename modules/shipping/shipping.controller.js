import { DeliveryTierModel } from "./lib/tiers.js";
import { DeliveryZoneModel } from "./lib/zones.js";
import { quoteForTenant } from "./lib/quote.js";

export class ShippingController {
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

  static async getZones(req, res, next) {
    try {
      const zones = await DeliveryZoneModel.list({ tenantId: req.tenantId });
      return res.json(zones);
    } catch (error) {
      next(error);
    }
  }

  static async createZone(req, res, next) {
    try {
      const zone = await DeliveryZoneModel.create({ tenantId: req.tenantId, data: req.body });
      return res.status(201).json({ message: "Zona de envío creada", zone });
    } catch (error) {
      next(error);
    }
  }

  static async updateZone(req, res, next) {
    try {
      const zone = await DeliveryZoneModel.update({
        tenantId: req.tenantId,
        zoneId: req.params.zoneId,
        data: req.body,
      });
      return res.json({ message: "Zona de envío actualizada", zone });
    } catch (error) {
      next(error);
    }
  }

  static async removeZone(req, res, next) {
    try {
      const { zonesEnabled } = await DeliveryZoneModel.remove({
        tenantId: req.tenantId,
        zoneId: req.params.zoneId,
      });
      return res.json({ message: "Zona de envío eliminada", deliveryZonesEnabled: zonesEnabled });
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
