import { Router } from "express";
import { TenantAttributeController } from "../controllers/tenant-attributes.js";
import { verifyToken, attachUser } from "../middleware/auth.js";
import { requirePermission } from "../middleware/permission.js";
import { requireOwnTenantParam } from "../middleware/tenant.js";
import { PERMISSIONS } from "../shared/permissions.js";
import { validate } from "../shared/middleware/validate.js";
import {
  tenantAttributeParams,
  setupTenantAttributes,
} from "../schemas/tenant-attribute.schema.js";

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
