import { Router } from "express";
import { MovementController } from "./movements.controller.js";
import { verifyToken } from "../../auth/auth.middleware.js";
import { requirePermission } from "../../auth/permission.middleware.js";
import { PERMISSIONS } from "../../auth/lib/permissions.js";
import { validate } from "../../../shared/middleware/validate.js";
import { movementSyncLimiter } from "../../../shared/middleware/rateLimit.js";
import { validateId } from "../../../shared/schemas/id.schema.js";
import {
  movementQuery,
  linkMovement,
  ignoreMovement,
} from "./movements.schema.js";

export const movementsRouter = Router();

// Vincular un movimiento es cobrar una orden: el mismo permiso que los
// `confirm-*` de /orders, no uno nuevo.
const orders = requirePermission(PERMISSIONS.ORDENES);

movementsRouter.get(
  "/",
  verifyToken,
  orders,
  validate({ query: movementQuery }),
  MovementController.getAll
);
// Antes de `/:id`, aunque sea POST: deja claro que `sync` no es un id.
movementsRouter.post("/sync", verifyToken, orders, movementSyncLimiter, MovementController.sync);
movementsRouter.get(
  "/:id",
  verifyToken,
  orders,
  validate({ params: validateId }),
  MovementController.getById
);
movementsRouter.post(
  "/:id/link",
  verifyToken,
  orders,
  validate({ params: validateId, body: linkMovement }),
  MovementController.link
);
movementsRouter.post(
  "/:id/ignore",
  verifyToken,
  orders,
  validate({ params: validateId, body: ignoreMovement }),
  MovementController.ignore
);
movementsRouter.post(
  "/:id/restore",
  verifyToken,
  orders,
  validate({ params: validateId }),
  MovementController.restore
);
