import { Router } from "express";
import { VariantController } from "./variants.controller.js";
import { requirePermission } from "../../auth/permission.middleware.js";
import {
  demoDailyQuota,
  demoLockDelete,
  demoLockFreeText,
  demoLockImage,
} from "../../auth/demo.middleware.js";
import { PERMISSIONS } from "../../auth/lib/permissions.js";
import { verifyToken } from "../../auth/auth.middleware.js";
import { validate } from "../../../shared/middleware/validate.js";
import {
  normalizeMultipartBody,
  requireBodyOrImage,
  uploadImage,
} from "../../../shared/middleware/upload.js";
import {
  createVariant,
  updateVariant,
  variantParams,
  variantListQuery,
} from "./variants.schema.js";

export const variantsRouter = Router();


const validation = {
  productId: validate({ params: variantParams }),
  create: validate({ params: variantParams, body: createVariant }),
  update: validate({ params: variantParams, body: updateVariant }),
  id: validate({ params: variantParams }),
  list: validate({ query: variantListQuery }),
};

variantsRouter.get(
  "/",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.list,
  VariantController.getAllForTenant
);

variantsRouter.get(
  "/:productId",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.productId,
  VariantController.getAll
);

variantsRouter.post(
  "/:productId",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  uploadImage,
  normalizeMultipartBody,
  demoLockImage,
  validation.create,
  demoDailyQuota("variants"),
  VariantController.create
);

variantsRouter.patch(
  "/:productId/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  uploadImage,
  normalizeMultipartBody,
  requireBodyOrImage,
  demoLockFreeText,
  demoLockImage,
  validation.update,
  VariantController.edit
);

variantsRouter.delete(
  "/:productId/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  demoLockDelete,
  validation.id,
  VariantController.delete
);
