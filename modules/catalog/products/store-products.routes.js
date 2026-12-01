import { Router } from "express";
import { StoreProductsController } from "./store-products.controller.js";
import { validate } from "../../../shared/middleware/validate.js";
import { productQuery } from "./products.schema.js";
import { validateId } from "../../../shared/schemas/id.schema.js";
import { optionalStoreAuth } from "../../auth/auth.middleware.js";

export const storeProductsRouter = Router();

const validation = {
  query: validate({ query: productQuery }),
  id: validate({ params: validateId }),
};

storeProductsRouter.get(
  "/",
  optionalStoreAuth,
  validation.query,
  StoreProductsController.getAll
);

storeProductsRouter.get(
  "/options",
  optionalStoreAuth,
  StoreProductsController.getVariantOptions
);

storeProductsRouter.get(
  "/:id",
  optionalStoreAuth,
  validation.id,
  StoreProductsController.getById
);

storeProductsRouter.get(
  "/:id/combo-options",
  optionalStoreAuth,
  validation.id,
  StoreProductsController.getComboOptions
);
