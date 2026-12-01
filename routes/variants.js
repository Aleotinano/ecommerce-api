import { Router } from "express";
import { variantsController } from "../controllers/variants.js";
import { requirePermission } from "../modules/auth/permission.middleware.js";
import { PERMISSIONS } from "../modules/auth/permissions.js";
import { verifyToken } from "../modules/auth/auth.middleware.js";
import { validate } from "../shared/middleware/validate.js";
import {
  normalizeMultipartBody,
  requireBodyOrImage,
  uploadImage,
} from "../shared/middleware/upload.js";
import {
  createVariant,
  updateVariant,
  variantParams,
  variantListQuery,
} from "../schemas/variant.schema.js";

export const variantRouter = Router();


const validation = {
  productId: validate({ params: variantParams }),
  create: validate({ params: variantParams, body: createVariant }),
  update: validate({ params: variantParams, body: updateVariant }),
  id: validate({ params: variantParams }),
  list: validate({ query: variantListQuery }),
};

variantRouter.get(
  "/",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.list,
  variantsController.getAllForTenant
);

variantRouter.get(
  "/:productId",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.productId,
  variantsController.getAll
);

variantRouter.post(
  "/:productId",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  uploadImage,
  normalizeMultipartBody,
  validation.create,
  variantsController.create
);

variantRouter.patch(
  "/:productId/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  uploadImage,
  normalizeMultipartBody,
  requireBodyOrImage,
  validation.update,
  variantsController.edit
);

variantRouter.delete(
  "/:productId/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.id,
  variantsController.delete
);
