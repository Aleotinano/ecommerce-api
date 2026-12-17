import { Router } from "express";
import { CategoryController } from "./categories.controller.js";
import { verifyToken } from "../../auth/auth.middleware.js";
import { requirePermission } from "../../auth/permission.middleware.js";
import {
  demoDailyQuota,
  demoLockDelete,
  demoLockFreeText,
  demoLockImage,
} from "../../auth/demo.middleware.js";
import { PERMISSIONS } from "../../auth/lib/permissions.js";
import { validate } from "../../../shared/middleware/validate.js";
import {
  normalizeMultipartBody,
  requireBodyOrImage,
  uploadImage,
} from "../../../shared/middleware/upload.js";
import {
  categoryQuery,
  createCategory,
  setCategoryAttributes,
  updateCategory,
} from "./categories.schema.js";
import { validateId } from "../../../shared/schemas/id.schema.js";

export const categoriesRouter = Router();

// Lecturas del catálogo: las usa la pantalla de catálogo y el mostrador (el cajero
// tiene `ordenes`, no `catalogo`).
const readCatalog = requirePermission(PERMISSIONS.CATALOGO, PERMISSIONS.ORDENES);


const validation = {
  create: validate({ body: createCategory }),
  update: validate({ body: updateCategory, params: validateId }),
  id: validate({ params: validateId }),
  attributes: validate({ body: setCategoryAttributes, params: validateId }),
  query: validate({ query: categoryQuery }),
};

categoriesRouter.get("/", verifyToken, readCatalog, validation.query, CategoryController.getAll);

categoriesRouter.get("/tree", verifyToken, readCatalog, validation.query, CategoryController.getTree);

categoriesRouter.get(
  "/:id",
  verifyToken,
  readCatalog,
  validation.id,
  CategoryController.getById
);

categoriesRouter.post(
  "/",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  uploadImage,
  normalizeMultipartBody,
  demoLockImage,
  validation.create,
  demoDailyQuota("categories"),
  CategoryController.create
);

categoriesRouter.patch(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  uploadImage,
  normalizeMultipartBody,
  requireBodyOrImage,
  demoLockFreeText,
  demoLockImage,
  validation.update,
  CategoryController.edit
);

categoriesRouter.put(
  "/:id/attributes",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.attributes,
  CategoryController.setAttributes
);

categoriesRouter.delete(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  demoLockDelete,
  validation.id,
  CategoryController.delete
);
