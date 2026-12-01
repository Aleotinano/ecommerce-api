import { Router } from "express";
import { PageSpecController } from "../controllers/page-spec.js";
import { verifyToken } from "../modules/auth/auth.middleware.js";
import { requirePermission } from "../modules/auth/permission.middleware.js";
import { PERMISSIONS } from "../modules/auth/permissions.js";
import { validate } from "../shared/middleware/validate.js";
import { pageSpecDraftBody } from "../schemas/page-spec.schema.js";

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
