import { Router } from "express";
import { StoreCategoriesController } from "../../controllers/store/categories.js";
import { validate } from "../../shared/middleware/validate.js";
import { validateId } from "../../shared/schemas/id.schema.js";
import { categoryQuery } from "../../schemas/category.schema.js";
import { optionalStoreAuth } from "../../modules/auth/auth.middleware.js";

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
