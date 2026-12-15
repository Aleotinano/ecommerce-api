import { Router } from "express";
import { ProductController } from "./products.controller.js";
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
  assignProductCategory,
  createProduct,
  productQuery,
  updateProduct,
} from "./products.schema.js";
import { validateId } from "../../../shared/schemas/id.schema.js";

export const productsRouter = Router();

// Lecturas del catálogo: las usa la pantalla de catálogo y el mostrador (el cajero
// tiene `ordenes`, no `catalogo`).
const readCatalog = requirePermission(PERMISSIONS.CATALOGO, PERMISSIONS.ORDENES);


const validation = {
  create: validate({ body: createProduct }),
  update: validate({ params: validateId, body: updateProduct }),
  assignCategory: validate({
    params: validateId,
    body: assignProductCategory,
  }),
  query: validate({ query: productQuery }),
  id: validate({ params: validateId }),
};

productsRouter.get(
  "/",
  verifyToken,
  readCatalog,
  validation.query,
  ProductController.getAll
);
productsRouter.get("/options", verifyToken, readCatalog, ProductController.getVariantOptions);
productsRouter.get(
  "/stats",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  ProductController.getStats
);
productsRouter.get("/:id", verifyToken, readCatalog, validation.id, ProductController.getById);
productsRouter.get(
  "/:id/combo-options",
  verifyToken,
  readCatalog,
  validation.id,
  ProductController.getComboOptions
);

productsRouter.post(
  "/",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  uploadImage,
  normalizeMultipartBody,
  demoLockImage,
  validation.create,
  demoDailyQuota("products"),
  ProductController.create
);

productsRouter.patch(
  "/:id/category",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.assignCategory,
  ProductController.assignCategory
);

productsRouter.patch(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  uploadImage,
  normalizeMultipartBody,
  requireBodyOrImage,
  demoLockFreeText,
  demoLockImage,
  validation.update,
  ProductController.edit
);

productsRouter.delete(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  demoLockDelete,
  validation.id,
  ProductController.delete
);
