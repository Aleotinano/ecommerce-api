import { Router } from "express";
import { StoreCategoriesController } from "./store-categories.controller.js";
import { validate } from "../../../shared/middleware/validate.js";
import { validateId } from "../../../shared/schemas/id.schema.js";
import { categoryQuery } from "./categories.schema.js";
import { optionalStoreAuth } from "../../auth/auth.middleware.js";

export const storeCategoriesRouter = Router();

const validation = {
  id: validate({ params: validateId }),
  query: validate({ query: categoryQuery }),
};

storeCategoriesRouter.get(
  "/",
  optionalStoreAuth,
  validation.query,
  StoreCategoriesController.getAll
);

storeCategoriesRouter.get(
  "/tree",
  optionalStoreAuth,
  validation.query,
  StoreCategoriesController.getTree
);

storeCategoriesRouter.get(
  "/:id",
  optionalStoreAuth,
  validation.id,
  StoreCategoriesController.getById
);
