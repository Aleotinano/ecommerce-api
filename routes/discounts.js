import { Router } from "express";
import { DiscountController } from "../controllers/discounts.js";
import { verifyToken } from "../modules/auth/auth.middleware.js";
import { requirePermission } from "../modules/auth/permission.middleware.js";
import { PERMISSIONS } from "../modules/auth/permissions.js";
import { validate } from "../shared/middleware/validate.js";
import { createDiscount, updateDiscount, discountQuery } from "../schemas/discount.schema.js";
import { validateId } from "../shared/schemas/id.schema.js";

export const discountsRouter = Router();

// Lecturas del catálogo: las usa la pantalla de catálogo y el mostrador (el cajero
// tiene `ordenes`, no `catalogo`).
const readCatalog = requirePermission(PERMISSIONS.CATALOGO, PERMISSIONS.ORDENES);


const validation = {
  create: validate({ body: createDiscount }),
  update: validate({ params: validateId, body: updateDiscount }),
  query: validate({ query: discountQuery }),
  id: validate({ params: validateId }),
};

discountsRouter.get("/", verifyToken, readCatalog, validation.query, DiscountController.getAll);

discountsRouter.get("/:id", verifyToken, readCatalog, validation.id, DiscountController.getById);

discountsRouter.post(
  "/",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.create,
  DiscountController.create
);

discountsRouter.patch(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.update,
  DiscountController.edit
);

discountsRouter.delete(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.id,
  DiscountController.delete
);
