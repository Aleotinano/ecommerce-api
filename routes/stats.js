import { Router } from "express";
import { StatsController } from "../controllers/stats.js";
import { verifyToken } from "../middleware/auth.js";
import { requirePermission } from "../middleware/permission.js";
import { PERMISSIONS } from "../shared/permissions.js";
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
