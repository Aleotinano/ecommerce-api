import { DEFAULTS } from "../../config.js";
import { createError } from "../utils/error.js";

export function requireBetaModules(req, res, next) {
  if (DEFAULTS.BETA_MODULES) return next();

  return next(
    createError("Este módulo no está disponible", "MODULE_DISABLED", 404),
  );
}

/** Caja y despacho congelados para el MVP: ver `CASH_DELIVERY_MODULES` en shared/schemas/env.schema.js. */
export function requireCashDeliveryModules(req, res, next) {
  if (DEFAULTS.CASH_DELIVERY_MODULES) return next();

  return next(
    createError("Este módulo no está disponible", "MODULE_DISABLED", 404),
  );
}
