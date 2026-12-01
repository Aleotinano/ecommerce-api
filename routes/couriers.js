import { Router } from "express";
import { CourierController } from "../controllers/couriers.js";
import { verifyToken } from "../modules/auth/auth.middleware.js";
import { requirePermission } from "../modules/auth/permission.middleware.js";
import { PERMISSIONS } from "../modules/auth/permissions.js";
import { validate } from "../shared/middleware/validate.js";
import {
  createCourier,
  updateCourier,
  courierQuery,
  courierRouteQuery,
  createSettlement,
} from "../schemas/courier.schema.js";
import { validateId } from "../shared/schemas/id.schema.js";
import {
  grantCourierAccess,
  resetPassword,
  updateCourierAccess,
} from "../modules/staff/staff.schema.js";

export const couriersRouter = Router();

// Leer la lista la necesitan los dos: quien administra repartidores y quien arma
// el reparto (el tablero de Despacho elige a quién asignarle).
const readCouriers = requirePermission(PERMISSIONS.REPARTIDORES, PERMISSIONS.DESPACHO);
const manageCouriers = requirePermission(PERMISSIONS.REPARTIDORES);
const dispatch = requirePermission(PERMISSIONS.DESPACHO);

const validation = {
  create: validate({ body: createCourier }),
  update: validate({ params: validateId, body: updateCourier }),
  query: validate({ query: courierQuery }),
  id: validate({ params: validateId }),
  route: validate({ params: validateId, query: courierRouteQuery }),
  settle: validate({ params: validateId, body: createSettlement }),
};

// Las lecturas también exigen staff, no solo las escrituras: `POST /login` no
// filtra por rol, así que un CUSTOMER registrado obtiene una cookie válida que
// pasa `verifyToken`. Todo lo de acá abajo devuelve datos de TODO el tenant sin
// filtrar por quién pregunta — la misma razón por la que `GET /orders/all`
// exige rol mientras que `GET /orders/` (solo las propias) no.
couriersRouter.get("/", verifyToken, readCouriers, validation.query, CourierController.getAll);
couriersRouter.get("/:id", verifyToken, readCouriers, validation.id, CourierController.getById);

// La más sensible de las tres: domicilio, teléfono y cuánto se le cobra a cada
// cliente con un pedido en la calle, todo junto en una respuesta.
couriersRouter.get(
  "/:id/route",
  verifyToken,
  dispatch,
  validation.route,
  CourierController.route
);
// La rendición: el paso que se muestra (cuánto se espera) y el que se confirma.
couriersRouter.get(
  "/:id/settlement",
  verifyToken,
  dispatch,
  validation.id,
  CourierController.settlementPreview
);
couriersRouter.post(
  "/:id/settlements",
  verifyToken,
  dispatch,
  validation.settle,
  CourierController.settle
);
couriersRouter.post(
  "/",
  verifyToken,
  manageCouriers,
  validation.create,
  CourierController.create
);
couriersRouter.patch(
  "/:id",
  verifyToken,
  manageCouriers,
  validation.update,
  CourierController.edit
);
couriersRouter.delete(
  "/:id",
  verifyToken,
  manageCouriers,
  validation.id,
  CourierController.delete
);

// La cuenta con la que el repartidor entra a «Mis envíos». La gestiona quien
// gestiona repartidores: dar de alta a un cadete nuevo y darle acceso son el
// mismo trámite.
couriersRouter.post(
  "/:id/access",
  verifyToken,
  manageCouriers,
  validate({ params: validateId, body: grantCourierAccess }),
  CourierController.grantAccess
);
couriersRouter.patch(
  "/:id/access",
  verifyToken,
  manageCouriers,
  validate({ params: validateId, body: updateCourierAccess }),
  CourierController.setAccess
);
couriersRouter.post(
  "/:id/access/password",
  verifyToken,
  manageCouriers,
  validate({ params: validateId, body: resetPassword }),
  CourierController.resetAccessPassword
);
