import { Router } from "express";
import { ShippingController } from "./shipping.controller.js";
import { verifyToken } from "../auth/auth.middleware.js";
import { requirePermission } from "../auth/permission.middleware.js";
import { PERMISSIONS } from "../auth/lib/permissions.js";
import { validate } from "../../shared/middleware/validate.js";
import {
  createDeliveryZone,
  deliveryQuote,
  deliveryZoneParams,
  replaceDeliveryTiers,
  updateDeliveryZone,
} from "./shipping.schema.js";

export const shippingRouter = Router();


const validation = {
  quote: validate({ body: deliveryQuote }),
  replaceTiers: validate({ body: replaceDeliveryTiers }),
  createZone: validate({ body: createDeliveryZone }),
  updateZone: validate({ params: deliveryZoneParams, body: updateDeliveryZone }),
  removeZone: validate({ params: deliveryZoneParams }),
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
shippingRouter.get(
  "/zones",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION, PERMISSIONS.DESPACHO, PERMISSIONS.ORDENES),
  ShippingController.getZones
);
shippingRouter.post(
  "/zones",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  validation.createZone,
  ShippingController.createZone
);
shippingRouter.patch(
  "/zones/:zoneId",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  validation.updateZone,
  ShippingController.updateZone
);
shippingRouter.delete(
  "/zones/:zoneId",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  validation.removeZone,
  ShippingController.removeZone
);
shippingRouter.post(
  "/quote",
  verifyToken,
  requirePermission(PERMISSIONS.ORDENES, PERMISSIONS.DESPACHO),
  validation.quote,
  ShippingController.quote
);
