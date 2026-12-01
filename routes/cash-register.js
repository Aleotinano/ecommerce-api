import { Router } from "express";
import { CashRegisterController } from "../controllers/cash-register.js";
import { verifyToken } from "../modules/auth/auth.middleware.js";
import { requirePermission } from "../modules/auth/permission.middleware.js";
import { PERMISSIONS } from "../modules/auth/permissions.js";
import { validate } from "../shared/middleware/validate.js";
import {
  cashCategoryQuery,
  cashSessionQuery,
  cashSummaryQuery,
  closeCashSession,
  createCashCategory,
  createCashMovement,
  openCashSession,
  updateCashCategory,
} from "../schemas/cash-register.schema.js";
import { validateId } from "../shared/schemas/id.schema.js";

export const cashRegisterRouter = Router();

// Operar la caja es backoffice: mismo criterio que el resto (`/promos`, `/stats`).
// El catálogo de etiquetas lo toca solo ADMIN — es configuración, no operación del
// turno.

const validation = {
  open: validate({ body: openCashSession }),
  close: validate({ body: closeCashSession }),
  movement: validate({ body: createCashMovement }),
  sessionQuery: validate({ query: cashSessionQuery }),
  summaryQuery: validate({ query: cashSummaryQuery }),
  categoryQuery: validate({ query: cashCategoryQuery }),
  createCategory: validate({ body: createCashCategory }),
  updateCategory: validate({ params: validateId, body: updateCashCategory }),
  id: validate({ params: validateId }),
};

cashRegisterRouter.use(verifyToken);

// OJO con el orden: todas las rutas de nombre fijo van ANTES de `/:id`, o
// `validateId` rechaza "current"/"summary"/"categories" con un 400.
cashRegisterRouter.get(
  "/current",
  requirePermission(PERMISSIONS.CAJA),
  CashRegisterController.current
);

cashRegisterRouter.post(
  "/open",
  requirePermission(PERMISSIONS.CAJA),
  validation.open,
  CashRegisterController.open
);

cashRegisterRouter.post(
  "/close",
  requirePermission(PERMISSIONS.CAJA),
  validation.close,
  CashRegisterController.close
);

cashRegisterRouter.post(
  "/movements",
  requirePermission(PERMISSIONS.CAJA),
  validation.movement,
  CashRegisterController.addMovement
);

cashRegisterRouter.get(
  "/summary",
  requirePermission(PERMISSIONS.CAJA),
  validation.summaryQuery,
  CashRegisterController.summary
);

// El período entero en una planilla ("el Excel de julio"). Antes de `/:id`.
cashRegisterRouter.get(
  "/export",
  requirePermission(PERMISSIONS.CAJA),
  validation.summaryQuery,
  CashRegisterController.exportPeriod
);

cashRegisterRouter.get(
  "/categories",
  requirePermission(PERMISSIONS.CAJA),
  validation.categoryQuery,
  CashRegisterController.listCategories
);

cashRegisterRouter.post(
  "/categories",
  requirePermission(PERMISSIONS.CAJA_CONFIGURAR),
  validation.createCategory,
  CashRegisterController.createCategory
);

cashRegisterRouter.patch(
  "/categories/:id",
  requirePermission(PERMISSIONS.CAJA_CONFIGURAR),
  validation.updateCategory,
  CashRegisterController.updateCategory
);

cashRegisterRouter.delete(
  "/categories/:id",
  requirePermission(PERMISSIONS.CAJA_CONFIGURAR),
  validation.id,
  CashRegisterController.deleteCategory
);

cashRegisterRouter.get(
  "/",
  requirePermission(PERMISSIONS.CAJA),
  validation.sessionQuery,
  CashRegisterController.getAll
);

cashRegisterRouter.get(
  "/:id",
  requirePermission(PERMISSIONS.CAJA),
  validation.id,
  CashRegisterController.getById
);

// Descarga del turno en Excel (3 hojas: arqueo, movimientos, resumen).
cashRegisterRouter.get(
  "/:id/export",
  requirePermission(PERMISSIONS.CAJA),
  validation.id,
  CashRegisterController.exportSession
);
