import { Router } from "express";
import { MyDeliveriesController } from "./my-deliveries.controller.js";
import { CourierModel } from "./couriers.service.js";
import { verifyToken } from "../../auth/auth.middleware.js";
import { requirePermission } from "../../auth/permission.middleware.js";
import { PERMISSIONS } from "../../auth/lib/permissions.js";
import { validate } from "../../../shared/middleware/validate.js";
import { orderDelivered, orderDeliveryFailed } from "../../orders/orders.schema.js";
import { validateId } from "../../../shared/schemas/id.schema.js";

export const myDeliveriesRouter = Router();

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
myDeliveriesRouter.use("/", verifyToken, requirePermission(PERMISSIONS.MIS_ENVIOS), resolveCourier);

const id = validate({ params: validateId });

myDeliveriesRouter.get("/deliveries", MyDeliveriesController.list);

myDeliveriesRouter.post("/runs/:id/depart", id, MyDeliveriesController.depart);

myDeliveriesRouter.post(
  "/deliveries/:id/delivered",
  id,
  validate({ body: orderDelivered }),
  MyDeliveriesController.markDelivered
);
// Un toque de más en el celular no puede obligarlo a llamar al local. Lo rendido
// no se deshace (la tabla de acciones lo corta): esa plata ya la firmó el admin.
myDeliveriesRouter.delete("/deliveries/:id/delivered", id, MyDeliveriesController.undoDelivery);
myDeliveriesRouter.post(
  "/deliveries/:id/failed",
  id,
  validate({ body: orderDeliveryFailed }),
  MyDeliveriesController.markFailed
);
myDeliveriesRouter.post("/deliveries/:id/retry", id, MyDeliveriesController.retry);
myDeliveriesRouter.post("/deliveries/:id/postpone", id, MyDeliveriesController.postpone);
