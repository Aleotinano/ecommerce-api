import { Router } from "express";
import { TenantAttributeController } from "./tenant-attributes.controller.js";
import { verifyToken, attachUser } from "../auth/auth.middleware.js";
import { requirePermission } from "../auth/permission.middleware.js";
import { requireOwnTenantParam } from "./tenant.middleware.js";
import { PERMISSIONS } from "../auth/lib/permissions.js";
import { validate } from "../../shared/middleware/validate.js";
import {
  tenantAttributeParams,
  replaceTenantAttributes,
} from "./tenant-attributes.schema.js";

export const tenantAttributesRouter = Router();


const validation = {
  get: validate({ params: tenantAttributeParams }),
  replace: validate({ params: tenantAttributeParams, body: replaceTenantAttributes }),
};

tenantAttributesRouter.get(
  "/:tenantId",
  attachUser,
  validation.get,
  TenantAttributeController.get
);

tenantAttributesRouter.put(
  "/:tenantId",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  requireOwnTenantParam,
  validation.replace,
  TenantAttributeController.replace
);
