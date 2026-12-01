import { Router } from "express";
import { StatsController } from "../controllers/stats.js";
import { verifyToken } from "../modules/auth/auth.middleware.js";
import { requirePermission } from "../modules/auth/permission.middleware.js";
import { PERMISSIONS } from "../modules/auth/permissions.js";
import { validate } from "../shared/middleware/validate.js";
import { StatsQuery } from "../schemas/stats.schema.js";

export const statsRouter = Router();


statsRouter.get(
  "/dashboard",
  verifyToken,
  requirePermission(PERMISSIONS.ESTADISTICAS),
  validate({ query: StatsQuery }),
  StatsController.get
);
