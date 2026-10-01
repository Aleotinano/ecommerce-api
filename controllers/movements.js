import { MovementModel } from "../services/movements/index.js";

export class MovementController {
  static async getAll(req, res, next) {
    try {
      const result = await MovementModel.list({ tenantId: req.tenantId, ...req.search });
      return res.json(result);
    } catch (error) {
      next(error);
    }
  }

  static async getById(req, res, next) {
    try {
      const movement = await MovementModel.getById({ tenantId: req.tenantId, id: req.params.id });
      return res.json(movement);
    } catch (error) {
      next(error);
    }
  }

  static async link(req, res, next) {
    try {
      const order = await MovementModel.link({
        tenantId: req.tenantId,
        movementId: req.params.id,
        orderId: req.body.orderId,
        actorId: req.user.id,
      });
      return res.json({ message: `Transferencia vinculada a la orden #${order.id}`, order });
    } catch (error) {
      next(error);
    }
  }

  static async ignore(req, res, next) {
    try {
      const movement = await MovementModel.ignore({
        tenantId: req.tenantId,
        id: req.params.id,
        actorId: req.user.id,
        note: req.body.note,
      });
      return res.json({ message: "Movimiento ignorado", movement });
    } catch (error) {
      next(error);
    }
  }

  static async restore(req, res, next) {
    try {
      const movement = await MovementModel.restore({ tenantId: req.tenantId, id: req.params.id });
      return res.json({ message: "Movimiento restaurado", movement });
    } catch (error) {
      next(error);
    }
  }

  static async sync(req, res, next) {
    try {
      const result = await MovementModel.sync({ tenantId: req.tenantId });
      return res.json(result);
    } catch (error) {
      next(error);
    }
  }
}
