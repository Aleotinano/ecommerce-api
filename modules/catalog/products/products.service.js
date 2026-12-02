import {
  getAll,
  getByAngle,
  getVariantOptions,
  getStats,
  getById,
  getDetail,
  getByIdForManagement,
} from "./use-cases/reads.js";
import { create } from "./use-cases/create.js";
import { edit } from "./use-cases/edit.js";
import { getComboOptions } from "./use-cases/combo-options.js";
import { assignCategory, deleteProduct } from "./use-cases/manage.js";

export { invalidateProductsCache } from "./lib/cache.js";

export const ProductModel = {
  getAll,
  getByAngle,
  getVariantOptions,
  getStats,
  getById,
  getDetail,
  getByIdForManagement,
  create,
  edit,
  getComboOptions,
  assignCategory,
  delete: deleteProduct,
};
