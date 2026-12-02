import { Router } from "express";
import { TenantConfigController } from "./tenant-config.controller.js";
import { verifyToken } from "../auth/auth.middleware.js";
import { requirePermission, requireActiveAccount } from "../auth/permission.middleware.js";
import { requireOwnTenantParam } from "./tenant.middleware.js";
import { PERMISSIONS } from "../auth/lib/permissions.js";
import { validate } from "../../shared/middleware/validate.js";
import {
  uploadImage,
  normalizeMultipartBody,
} from "../../shared/middleware/upload.js";
import {
  getTenantConfig,
  updateTenantConfig,
  updateTenantConfigLogo,
  deleteTenantConfigLogo,
} from "./tenant-config.schema.js";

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
