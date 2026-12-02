import { Router } from "express";
import { MyDeliveriesController } from "../controllers/my-deliveries.js";
import { CourierModel } from "../services/couriers.js";
import { verifyToken } from "../modules/auth/auth.middleware.js";
import { requirePermission } from "../modules/auth/permission.middleware.js";
import { PERMISSIONS } from "../modules/auth/permissions.js";
import { validate } from "../shared/middleware/validate.js";
import { orderDelivered, orderDeliveryFailed } from "../modules/orders/orders.schema.js";
import { validateId } from "../shared/schemas/id.schema.js";

export const meRouter = Router();

// El cadete de la cuenta, resuelto UNA vez: todo lo de abajo se limita a sus
// pedidos con ese id, nunca con uno que venga en el request.
async function resolveCourier(req, _res, next) {
  try {
    req.courier = await CourierModel.getForUser({ tenantId: req.tenantId, userId: req.user.id });
    next();
  } catch (error) {
    next(error);
  }
}

// «Mis envíos»: el repartidor sale, entrega y resuelve el «no estaba» de lo suyo.
// Reasignar, corregir la ubicación y rendir quedan en el panel: son decisiones
// del local, no de quien lleva el pedido.
meRouter.use("/", verifyToken, requirePermission(PERMISSIONS.MIS_ENVIOS), resolveCourier);

const id = validate({ params: validateId });

meRouter.get("/deliveries", MyDeliveriesController.list);

meRouter.post("/runs/:id/depart", id, MyDeliveriesController.depart);

meRouter.post(
  "/deliveries/:id/delivered",
  id,
  validate({ body: orderDelivered }),
  MyDeliveriesController.markDelivered
);
// Un toque de más en el celular no puede obligarlo a llamar al local. Lo rendido
// no se deshace (la tabla de acciones lo corta): esa plata ya la firmó el admin.
meRouter.delete("/deliveries/:id/delivered", id, MyDeliveriesController.undoDelivery);
meRouter.post(
  "/deliveries/:id/failed",
  id,
  validate({ body: orderDeliveryFailed }),
  MyDeliveriesController.markFailed
);
meRouter.post("/deliveries/:id/retry", id, MyDeliveriesController.retry);
meRouter.post("/deliveries/:id/postpone", id, MyDeliveriesController.postpone);
