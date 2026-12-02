import { Router } from "express";
import { MercadoPagoController } from "./mercadopago.controller.js";
import { verifyToken } from "../auth/auth.middleware.js";
import { requirePermission } from "../auth/permission.middleware.js";
import { PERMISSIONS } from "../auth/lib/permissions.js";
import { validate } from "../../shared/middleware/validate.js";
import { webhookLimiter } from "../../shared/middleware/rateLimit.js";
import { validateId } from "../../shared/schemas/id.schema.js";

export const mercadopagoRouter = Router();

const validation = {
  id: validate({ params: validateId }),
};

mercadopagoRouter.get("/success", (req, res) => {
  console.log("[MP][back_url][success]", req.query);
  return res.status(200).send("Pago aprobado. Ya podes volver a la app.");
});

mercadopagoRouter.get("/failure", (req, res) => {
  console.log("[MP][back_url][failure]", req.query);
  return res.status(200).send("Pago rechazado o cancelado.");
});

mercadopagoRouter.get("/pending", (req, res) => {
  console.log("[MP][back_url][pending]", req.query);
  return res.status(200).send("Pago pendiente.");
});

mercadopagoRouter.post("/webhook", webhookLimiter, MercadoPagoController.getWebhook);

mercadopagoRouter.post(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.ORDENES),
  validation.id,
  MercadoPagoController.create
);
