import { Router } from "express";
import { TenantConfigController } from "../controllers/tenant-config.js";
import { verifyToken, attachUser } from "../middleware/auth.js";
import { requirePermission } from "../middleware/permission.js";
import { requireOwnTenantParam } from "../middleware/tenant.js";
import { PERMISSIONS } from "../lib/permissions.js";
import { validate } from "../middleware/validate.js";
import {
  uploadImage,
  normalizeMultipartBody,
} from "../middleware/upload.js";
import {
  getTenantConfig,
  updateTenantConfig,
  updateTenantConfigLogo,
  deleteTenantConfigLogo,
} from "../schemas/tenant-config.schema.js";

export const tenantConfigRouter = Router();


const validation = {
  getId: validate({ params: getTenantConfig }),
  update: validate({ params: getTenantConfig, body: updateTenantConfig }),
  uploadLogo: validate({ params: updateTenantConfigLogo }),
  deleteLogo: validate({ params: deleteTenantConfigLogo }),
};

tenantConfigRouter.get(
  "/:tenantId",
  attachUser,
  validation.getId,
  TenantConfigController.get
);

tenantConfigRouter.patch(
  "/:tenantId",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  requireOwnTenantParam,
  validation.update,
  TenantConfigController.update
);

tenantConfigRouter.patch(
  "/:tenantId/logo",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  requireOwnTenantParam,
  uploadImage,
  normalizeMultipartBody,
  validation.uploadLogo,
  TenantConfigController.uploadLogo
);

tenantConfigRouter.delete(
  "/:tenantId/logo",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  requireOwnTenantParam,
  validation.deleteLogo,
  TenantConfigController.deleteLogo
);
