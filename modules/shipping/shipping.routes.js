import { Router } from "express";
import { DeliveryController } from "./shipping.controller.js";
import { verifyToken } from "../auth/auth.middleware.js";
import { requirePermission } from "../auth/permission.middleware.js";
import { PERMISSIONS } from "../auth/permissions.js";
import { validate } from "../../shared/middleware/validate.js";
import { deliveryQuote, replaceDeliveryTiers } from "./shipping.schema.js";

export const deliveryRouter = Router();


const validation = {
  quote: validate({ body: deliveryQuote }),
  replaceTiers: validate({ body: replaceDeliveryTiers }),
};

// La tabla se edita en Configuración y la leen el despacho y el mostrador para cotizar.
deliveryRouter.get(
  "/tiers",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION, PERMISSIONS.DESPACHO, PERMISSIONS.ORDENES),
  DeliveryController.getTiers
);
deliveryRouter.put(
  "/tiers",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  validation.replaceTiers,
  DeliveryController.replaceTiers
);
deliveryRouter.post(
  "/quote",
  verifyToken,
  requirePermission(PERMISSIONS.ORDENES, PERMISSIONS.DESPACHO),
  validation.quote,
  DeliveryController.quote
);
