import { TenantAttributeModel } from "./tenant-attributes.service.js";

export class TenantAttributeController {
  static async get(req, res, next) {
    try {
      const { tenantId } = req.params;

      const attributes = await TenantAttributeModel.get({
        tenantId: parseInt(tenantId),
      });

      res.json({ attributes });
    } catch (error) {
      next(error);
    }
  }

  static async replace(req, res, next) {
    try {
      const { tenantId } = req.params;
      const { attributes } = req.body;

      const saved = await TenantAttributeModel.replace({
        tenantId: parseInt(tenantId),
        attributes,
      });

      res.json({
        message: "Atributos guardados",
        attributes: saved,
      });
    } catch (error) {
      next(error);
    }
  }
}
