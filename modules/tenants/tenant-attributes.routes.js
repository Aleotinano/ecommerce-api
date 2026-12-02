import { Router } from "express";
import { TenantAttributeController } from "./tenant-attributes.controller.js";
import { verifyToken, attachUser } from "../auth/auth.middleware.js";
import { requirePermission } from "../auth/permission.middleware.js";
import { requireOwnTenantParam } from "./tenant.middleware.js";
import { PERMISSIONS } from "../auth/lib/permissions.js";
import { validate } from "../../shared/middleware/validate.js";
import {
  tenantAttributeParams,
  setupTenantAttributes,
} from "./tenant-attributes.schema.js";

export const tenantAttributesRouter = Router();


const validation = {
  get: validate({ params: tenantAttributeParams }),
  setup: validate({ params: tenantAttributeParams, body: setupTenantAttributes }),
};

tenantAttributesRouter.get(
  "/:tenantId",
  attachUser,
  validation.get,
  TenantAttributeController.get
);

// Setup ONE-TIME del catálogo (onboarding). Si ya existe devuelve 409 — no hay
// edición posterior por API: cambiar el catálogo rompería las variantes existentes.
tenantAttributesRouter.put(
  "/:tenantId",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  requireOwnTenantParam,
  validation.setup,
  TenantAttributeController.setup
);
