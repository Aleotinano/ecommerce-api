import { Router } from "express";
import { TenantConfigController } from "../controllers/tenant-config.js";
import { verifyToken } from "../middleware/auth.js";
import { requirePermission, requireActiveAccount } from "../middleware/permission.js";
import { requireOwnTenantParam } from "../middleware/tenant.js";
import { PERMISSIONS } from "../shared/permissions.js";
import { validate } from "../shared/middleware/validate.js";
import {
  uploadImage,
  normalizeMultipartBody,
} from "../shared/middleware/upload.js";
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

// Con login: es la config completa del panel. La tienda lee `GET /store/config`.
tenantConfigRouter.get(
  "/:tenantId",
  verifyToken,
  requireActiveAccount,
  validation.getId,
  requireOwnTenantParam,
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
