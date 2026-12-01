import { Router } from "express";
import { mercadopagoController } from "../../controllers/mercadopago.js";
import { validate } from "../../shared/middleware/validate.js";
import { validateId } from "../../shared/schemas/id.schema.js";
import { verifyStoreToken } from "../../modules/auth/auth.middleware.js";

export const storeMercadopagoRouter = Router();

storeMercadopagoRouter.post(
  "/:id",
  verifyStoreToken,
  validate({ params: validateId }),
  mercadopagoController.create
);
