import { Router } from "express";
import { StaffController } from "./staff.controller.js";
import { verifyToken } from "../auth/auth.middleware.js";
import { requirePermission } from "../auth/permission.middleware.js";
import { validate } from "../../shared/middleware/validate.js";
import { PERMISSIONS } from "../auth/lib/permissions.js";
import { createStaff, resetPassword, updateStaff } from "./staff.schema.js";
import { validateId } from "../../shared/schemas/id.schema.js";

export const staffRouter = Router();

// «Personal → Equipo». Solo el Admin: dar de alta a alguien es darle acceso a la
// plata y a los datos de los clientes.
const equipo = requirePermission(PERMISSIONS.EQUIPO);

staffRouter.get("/", verifyToken, equipo, StaffController.list);

staffRouter.post("/", verifyToken, equipo, validate({ body: createStaff }), StaffController.create);

staffRouter.patch(
  "/:id",
  verifyToken,
  equipo,
  validate({ params: validateId, body: updateStaff }),
  StaffController.update
);

staffRouter.post(
  "/:id/password",
  verifyToken,
  equipo,
  validate({ params: validateId, body: resetPassword }),
  StaffController.resetPassword
);
