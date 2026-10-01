import { Router } from "express";
import { CategoryController } from "../controllers/categories.js";
import { verifyToken } from "../middleware/auth.js";
import { requirePermission } from "../middleware/permission.js";
import { PERMISSIONS } from "../lib/permissions.js";
import { validate } from "../middleware/validate.js";
import {
  normalizeMultipartBody,
  requireBodyOrImage,
  uploadImage,
} from "../middleware/upload.js";
import { createCategory, updateCategory } from "../schemas/category.schema.js";
import { validateId } from "../schemas/id.schema.js";

export const categoriesRouter = Router();


const validation = {
  create: validate({ body: createCategory }),
  update: validate({ body: updateCategory, params: validateId }),
  id: validate({ params: validateId }),
};

categoriesRouter.get("/", verifyToken, CategoryController.getAll);

categoriesRouter.get("/tree", verifyToken, CategoryController.getTree);

categoriesRouter.get(
  "/:id",
  verifyToken,
  validation.id,
  CategoryController.getById
);

categoriesRouter.post(
  "/",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  uploadImage,
  normalizeMultipartBody,
  validation.create,
  CategoryController.create
);

categoriesRouter.patch(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  uploadImage,
  normalizeMultipartBody,
  requireBodyOrImage,
  validation.update,
  CategoryController.edit
);

categoriesRouter.delete(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.id,
  CategoryController.delete
);
