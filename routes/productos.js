import { Router } from "express";
import { productsController } from "../controllers/productos.js";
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
  assignProductCategory,
  createProduct,
  productQuery,
  updateProduct,
} from "../schemas/product.schema.js";
import { validateId } from "../shared/schemas/id.schema.js";

export const productosRouter = Router();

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

productosRouter.get(
  "/",
  verifyToken,
  readCatalog,
  validation.query,
  productsController.getAll
);
productosRouter.get("/options", verifyToken, readCatalog, productsController.getVariantOptions);
productosRouter.get(
  "/stats",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  productsController.getStats
);
productosRouter.get("/:id", verifyToken, readCatalog, validation.id, productsController.getById);
productosRouter.get(
  "/:id/combo-options",
  verifyToken,
  readCatalog,
  validation.id,
  productsController.getComboOptions
);

productosRouter.post(
  "/",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  uploadImage,
  normalizeMultipartBody,
  validation.create,
  productsController.create
);

productosRouter.patch(
  "/:id/category",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.assignCategory,
  productsController.assignCategory
);

productosRouter.patch(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  uploadImage,
  normalizeMultipartBody,
  requireBodyOrImage,
  validation.update,
  productsController.edit
);

productosRouter.delete(
  "/:id",
  verifyToken,
  requirePermission(PERMISSIONS.CATALOGO),
  validation.id,
  productsController.delete
);
