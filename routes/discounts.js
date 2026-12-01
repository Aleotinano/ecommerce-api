import { Router } from "express";
import { DiscountController } from "../controllers/discounts.js";
import { verifyToken } from "../middleware/auth.js";
import { requirePermission } from "../middleware/permission.js";
import { PERMISSIONS } from "../lib/permissions.js";
import { validate } from "../middleware/validate.js";
import { createDiscount, updateDiscount, discountQuery } from "../schemas/discount.schema.js";
import { validateId } from "../schemas/id.schema.js";

export const discountsRouter = Router();


const validation = {
  create: validate({ body: createDiscount }),
  update: validate({ params: validateId, body: updateDiscount }),
  query: validate({ query: discountQuery }),
  id: validate({ params: validateId }),
};

discountsRouter.get("/", verifyToken, validation.query, DiscountController.getAll);

discountsRouter.get("/:id", verifyToken, validation.id, DiscountController.getById);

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
