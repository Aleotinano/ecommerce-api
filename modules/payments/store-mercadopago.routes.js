import { Router } from "express";
import { MercadoPagoController } from "./mercadopago.controller.js";
import { validate } from "../../shared/middleware/validate.js";
import { validateId } from "../../shared/schemas/id.schema.js";
import { verifyStoreToken } from "../auth/auth.middleware.js";

export const storeMercadopagoRouter = Router();

storeMercadopagoRouter.post(
  "/:id",
  verifyStoreToken,
  validate({ params: validateId }),
  MercadoPagoController.create
);
