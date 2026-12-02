import { Router } from "express";
import { PageSpecController } from "./page-spec.controller.js";
import { verifyToken } from "../../auth/auth.middleware.js";
import { requirePermission } from "../../auth/permission.middleware.js";
import { PERMISSIONS } from "../../auth/lib/permissions.js";
import { validate } from "../../../shared/middleware/validate.js";
import { pageSpecDraftBody } from "./page-spec.schema.js";

export const pageSpecRouter = Router();


// Borrador actual del tenant
pageSpecRouter.get(
  "/",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  PageSpecController.getDraft
);

// Guardar/actualizar el borrador (no publica)
pageSpecRouter.put(
  "/draft",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  validate({ body: pageSpecDraftBody }),
  PageSpecController.saveDraft
);

// Publicar: promueve el borrador a publicado (acción humana)
pageSpecRouter.post(
  "/publish",
  verifyToken,
  requirePermission(PERMISSIONS.CONFIGURACION),
  PageSpecController.publish
);
