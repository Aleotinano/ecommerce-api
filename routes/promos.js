import { Router } from "express";
import { PromoController } from "../controllers/promos.js";
import { verifyToken } from "../middleware/auth.js";
import { requirePermission } from "../middleware/permission.js";
import { PERMISSIONS } from "../lib/permissions.js";
import { validate } from "../middleware/validate.js";
import { createPromo, updatePromo, promoQuery } from "../schemas/promo.schema.js";
import { validateId } from "../schemas/id.schema.js";

export const promosRouter = Router();


const validation = {
  create: validate({ body: createPromo }),
  update: validate({ params: validateId, body: updatePromo }),
  query: validate({ query: promoQuery }),
  id: validate({ params: validateId }),
};

promosRouter.get("/", verifyToken, validation.query, PromoController.getAll);

promosRouter.get("/:id", verifyToken, validation.id, PromoController.getById);

promosRouter.post(
  "/",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.create,
  PromoController.create
);

promosRouter.patch(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.update,
  PromoController.edit
);

promosRouter.delete(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.id,
  PromoController.delete
);
