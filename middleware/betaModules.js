import { DEFAULTS } from "../config.js";
import { createError } from "../helpers/error.js";

export function requireBetaModules(req, res, next) {
  if (DEFAULTS.BETA_MODULES) return next();

  return next(
    createError("Este módulo no está disponible", "MODULE_DISABLED", 404),
  );
}
