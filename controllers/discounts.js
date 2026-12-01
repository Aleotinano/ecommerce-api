import { DiscountModel } from "../services/discounts.js";

export class DiscountController {
  static async getAll(req, res, next) {
    try {
      const { isActive, productId, limit, offset } = req.search;
      const discounts = await DiscountModel.getAll({
        tenantId: req.tenantId,
        isActive,
        productId,
        limit,
        offset,
      });
      return res.json(discounts);
    } catch (error) {
      next(error);
    }
  }

  static async getById(req, res, next) {
    try {
      const { id } = req.params;
      const discount = await DiscountModel.getById({ tenantId: req.tenantId, id });
      return res.json(discount);
    } catch (error) {
      next(error);
    }
  }

  static async create(req, res, next) {
    try {
      const discount = await DiscountModel.create({ tenantId: req.tenantId, ...req.body });
      return res.status(201).json({ message: "Descuento creado", promo: discount });
    } catch (error) {
      next(error);
    }
  }

  static async edit(req, res, next) {
    try {
      const { id } = req.params;
      const discount = await DiscountModel.edit({ tenantId: req.tenantId, id, ...req.body });
      return res.json({ message: "Descuento actualizado", promo: discount });
    } catch (error) {
      next(error);
    }
  }

  static async delete(req, res, next) {
    try {
      const { id } = req.params;
      await DiscountModel.delete({ tenantId: req.tenantId, id });
      return res.json({ message: "Descuento eliminado" });
    } catch (error) {
      next(error);
    }
  }
}
