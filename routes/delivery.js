import { Router } from "express";
import { DeliveryController } from "../controllers/delivery.js";
import { verifyToken } from "../modules/auth/auth.middleware.js";
import { requirePermission } from "../modules/auth/permission.middleware.js";
import { PERMISSIONS } from "../modules/auth/permissions.js";
import { validate } from "../shared/middleware/validate.js";
import { deliveryQuote, replaceDeliveryTiers } from "../schemas/delivery.schema.js";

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
