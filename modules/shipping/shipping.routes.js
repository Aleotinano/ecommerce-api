import { Router } from "express";
import { ShippingController } from "./shipping.controller.js";
import { verifyToken } from "../auth/auth.middleware.js";
import { requirePermission } from "../auth/permission.middleware.js";
import { PERMISSIONS } from "../auth/lib/permissions.js";
import { validate } from "../../shared/middleware/validate.js";
import { deliveryQuote, replaceDeliveryTiers } from "./shipping.schema.js";

export const shippingRouter = Router();


const validation = {
  quote: validate({ body: deliveryQuote }),
  replaceTiers: validate({ body: replaceDeliveryTiers }),
};

// La tabla se edita en Configuración y la leen el despacho y el mostrador para cotizar.
shippingRouter.get(
  "/tiers",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION, PERMISSIONS.DESPACHO, PERMISSIONS.ORDENES),
  ShippingController.getTiers
);
shippingRouter.put(
  "/tiers",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  validation.replaceTiers,
  ShippingController.replaceTiers
);
shippingRouter.post(
  "/quote",
  verifyToken,
  requirePermission(PERMISSIONS.ORDENES, PERMISSIONS.DESPACHO),
  validation.quote,
  ShippingController.quote
);
