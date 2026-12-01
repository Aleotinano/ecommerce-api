import { Router } from "express";
import { DeliveryRunController } from "../controllers/delivery-runs.js";
import { verifyToken } from "../middleware/auth.js";
import { requirePermission } from "../middleware/permission.js";
import { PERMISSIONS } from "../shared/permissions.js";
import { validate } from "../shared/middleware/validate.js";
import { validateId } from "../schemas/id.schema.js";

export const deliveryRunsRouter = Router();

// «Marcar que salió»: sale la vuelta entera, no un pedido. Por eso es un recurso
// propio y no una ruta de `/orders/:id`.
deliveryRunsRouter.post(
  "/:id/depart",
  verifyToken,
  requirePermission(PERMISSIONS.DESPACHO),
  validate({ params: validateId }),
  DeliveryRunController.depart
);
