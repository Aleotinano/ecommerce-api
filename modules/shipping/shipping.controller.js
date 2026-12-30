import { DeliveryZoneModel } from "./lib/zones.js";
import { quoteForTenant } from "./lib/quote.js";

export class ShippingController {
  // Ya no hay escalones. El panel publicado los sigue pidiendo y, sin respuesta, Despacho
  // no carga: se borra cuando salga el panel de Envíos nuevo.
  static getTiers(_req, res) {
    return res.json([]);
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

  static async reorderZones(req, res, next) {
    try {
      await DeliveryZoneModel.reorder({ tenantId: req.tenantId, zoneIds: req.body.zoneIds });
      return res.json({ message: "Orden de las zonas guardado" });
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
      const { pricingEnabled } = await DeliveryZoneModel.remove({
        tenantId: req.tenantId,
        zoneId: req.params.zoneId,
      });
      return res.json({ message: "Zona de envío eliminada", deliveryPricingEnabled: pricingEnabled });
    } catch (error) {
      next(error);
    }
  }

  // Para probar una dirección desde el panel. A diferencia de la del storefront, acepta
  // `itemsTotal` en el body porque no hay un carrito de donde leerlo.
  static async quote(req, res, next) {
    try {
      const { lat, lng, itemsTotal } = req.body;
      const result = await quoteForTenant({
        tenantId: req.tenantId,
        lat,
        lng,
        itemsTotal: itemsTotal ?? null,
        forMerchant: true,
      });
      return res.json(result);
    } catch (error) {
      next(error);
    }
  }
}
