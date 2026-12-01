import { Router } from "express";
import { ContentSuggestionController } from "../controllers/content-suggestions.js";
import { verifyToken } from "../modules/auth/auth.middleware.js";
import { requirePermission } from "../modules/auth/permission.middleware.js";
import { PERMISSIONS } from "../modules/auth/permissions.js";
import { validate } from "../shared/middleware/validate.js";
import {
  suggestionRangeQuery,
  productIdParam,
  generateBody,
  refineBody,
} from "../schemas/content-suggestion.schema.js";

export const contentSuggestionsRouter = Router();


// Timeline: rango completo de dias (range=7|15|30, default 7)
contentSuggestionsRouter.get(
  "/",
  verifyToken,
  requirePermission(PERMISSIONS.SUGERENCIAS),
  validate({ query: suggestionRangeQuery }),
  ContentSuggestionController.getRange
);

// Sugerencia de contenido del dia (se crea on-demand si no existe)
contentSuggestionsRouter.get(
  "/today",
  verifyToken,
  requirePermission(PERMISSIONS.SUGERENCIAS),
  ContentSuggestionController.getToday
);

// Tab de producto: angulos que aplican a un producto puntual
contentSuggestionsRouter.get(
  "/products/:productId/angles",
  verifyToken,
  requirePermission(PERMISSIONS.SUGERENCIAS),
  validate({ params: productIdParam }),
  ContentSuggestionController.getProductAngles
);

// Tab de producto: genera (o sirve cacheado) el copy de un producto + angulo
contentSuggestionsRouter.post(
  "/products/:productId/generate",
  verifyToken,
  requirePermission(PERMISSIONS.SUGERENCIAS),
  validate({ params: productIdParam, body: generateBody }),
  ContentSuggestionController.generateForProduct
);

// Tab de producto: variacion efimera de un copy ya generado
contentSuggestionsRouter.post(
  "/refine",
  verifyToken,
  requirePermission(PERMISSIONS.SUGERENCIAS),
  validate({ body: refineBody }),
  ContentSuggestionController.refineProductCopy
);
