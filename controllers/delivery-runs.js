import { OrderModel } from "../services/orders/index.js";
import { staffActor } from "../services/orders/use-cases/delivery.js";

export class DeliveryRunController {
  static async depart(req, res, next) {
    try {
      const run = await OrderModel.departRun({
        tenantId: req.tenantId,
        runId: req.params.id,
        actor: staffActor(req.user.id),
      });

      return res.json({
        message: "Salió la vuelta",
        run: {
          id: run.id,
          courierId: run.courierId,
          createdAt: run.createdAt,
          departedAt: run.departedAt,
          lastEventAt: run.lastEventAt,
        },
      });
    } catch (error) {
      next(error);
    }
  }
}
