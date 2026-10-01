import { Router } from "express";
import { DeliveryController } from "../controllers/delivery.js";
import { verifyToken } from "../middleware/auth.js";
import { requirePermission } from "../middleware/permission.js";
import { PERMISSIONS } from "../lib/permissions.js";
import { validate } from "../middleware/validate.js";
import { deliveryQuote, replaceDeliveryTiers } from "../schemas/delivery.schema.js";

export const deliveryRouter = Router();


const validation = {
  quote: validate({ body: deliveryQuote }),
  replaceTiers: validate({ body: replaceDeliveryTiers }),
};

deliveryRouter.get("/tiers", verifyToken, DeliveryController.getTiers);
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
