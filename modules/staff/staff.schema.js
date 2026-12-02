import { z } from "zod";
import { STAFF_ROLES } from "../auth/lib/permissions.js";
import { emailField, passwordField, usernameField } from "../auth/auth.schema.js";

const staffRole = z.enum([...STAFF_ROLES], {
  errorMap: () => ({ message: "El rol debe ser ADMIN, STAFF o CASHIER" }),
});

// La contraseña la elige el admin y se la entrega a mano: el mail está apagado,
// no hay invitación que mandar.
export const createStaff = z.object({
  username: usernameField,
  email: emailField,
  password: passwordField,
  role: staffRole,
});

export const updateStaff = z
  .object({
    role: staffRole.optional(),
    isActive: z.boolean({ invalid_type_error: "isActive debe ser true o false" }).optional(),
  })
  .refine((data) => data.role !== undefined || data.isActive !== undefined, {
    message: "Mandá el rol o si está activa",
  });

export const resetPassword = z.object({
  password: passwordField,
});

// La cuenta de un repartidor: email y contraseña. El nombre de usuario sale de su
// ficha, que es como lo conoce el local.
export const grantCourierAccess = z.object({
  email: emailField,
  password: passwordField,
});

export const updateCourierAccess = z.object({
  isActive: z.boolean({
    required_error: "isActive es requerido",
    invalid_type_error: "isActive debe ser true o false",
  }),
});
