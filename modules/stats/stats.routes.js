import { Router } from "express";
import { StatsController } from "./stats.controller.js";
import { verifyToken } from "../auth/auth.middleware.js";
import { requirePermission } from "../auth/permission.middleware.js";
import { PERMISSIONS } from "../auth/lib/permissions.js";
import { validate } from "../../shared/middleware/validate.js";
import { StatsQuery } from "./stats.schema.js";

export const statsRouter = Router();


statsRouter.get(
  "/dashboard",
  verifyToken,
  requirePermission(PERMISSIONS.ESTADISTICAS),
  validate({ query: StatsQuery }),
  StatsController.get
);
