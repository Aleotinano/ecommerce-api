import { Router } from "express";
import { MercadoPagoController, MercadoPagoOAuthController } from "./mercadopago.controller.js";
import { verifyToken } from "../auth/auth.middleware.js";
import { requirePermission } from "../auth/permission.middleware.js";
import { PERMISSIONS } from "../auth/lib/permissions.js";
import { z } from "zod";
import { validate } from "../../shared/middleware/validate.js";
import { webhookLimiter } from "../../shared/middleware/rateLimit.js";

export const mercadopagoRouter = Router();

const webhookParams = z.object({ tenantId: z.coerce.number().int().positive() });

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

// Un webhook por tenant: la URL dice de qué comercio es la cuenta, y con su token
// se verifica el pago (ver MercadoPagoModel.handleWebhook). Sin login, como todo
// webhook; lo que lo protege es esa verificación, no la URL.
mercadopagoRouter.post(
  "/webhook/:tenantId",
  webhookLimiter,
  validate({ params: webhookParams }),
  MercadoPagoController.webhook
);

mercadopagoRouter.get(
  "/account",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  MercadoPagoController.account
);

// "Conectar Mercado Pago" desde Configuración. POST y no GET para que la demo lo
// frene como al resto de la escritura de Configuración (`lockedInDemo`).
mercadopagoRouter.post(
  "/oauth/connect",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  MercadoPagoOAuthController.connect
);

// La vuelta desde MP. Sin login: lo que dice de qué tenant es la cuenta es el
// `state` firmado que armó `/oauth/connect`.
mercadopagoRouter.get("/oauth/callback", webhookLimiter, MercadoPagoOAuthController.callback);
