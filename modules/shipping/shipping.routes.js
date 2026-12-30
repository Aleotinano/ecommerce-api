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
  reorderDeliveryZones,
  updateDeliveryZone,
} from "./shipping.schema.js";

export const shippingRouter = Router();

const validation = {
  quote: validate({ body: deliveryQuote }),
  createZone: validate({ body: createDeliveryZone }),
  reorderZones: validate({ body: reorderDeliveryZones }),
  updateZone: validate({ params: deliveryZoneParams, body: updateDeliveryZone }),
  removeZone: validate({ params: deliveryZoneParams }),
};

shippingRouter.get(
  "/tiers",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION, PERMISSIONS.DESPACHO, PERMISSIONS.ORDENES),
  ShippingController.getTiers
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
shippingRouter.put(
  "/zones/order",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  validation.reorderZones,
  ShippingController.reorderZones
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
  requirePermission(PERMISSIONS.CONFIGURACION, PERMISSIONS.ORDENES, PERMISSIONS.DESPACHO),
  validation.quote,
  ShippingController.quote
);
