import prisma from "../../shared/infra/prisma.js";
import { createError } from "../../shared/utils/error.js";
import { can, PERMISSIONS } from "./lib/permissions.js";

/**
 * Deja pasar si el usuario tiene ALGUNO de los permisos pedidos (modules/auth/lib/permissions.js).
 * Va después de `verifyToken`.
 *
 * El rol y si la cuenta está activa se leen de la BASE, no del token: el token dura
 * días, y desactivar a alguien o bajarle el rol tiene que valer en el momento, no
 * cuando se le venza la sesión. Es una consulta por id por request guardado; a la
 * escala de un local no se nota.
 */
export const requirePermission = (...permissions) => {
  return async (req, _res, next) => {
    try {
      if (!req.user) {
        return next(createError("Debes iniciar sesión", "UNAUTHORIZED", 401));
      }

      const user = await prisma.user.findFirst({
        where: { id: req.user.id, tenantId: req.tenantId },
        select: { role: true, isActive: true },
      });

      if (!user || !user.isActive) {
        return next(createError("Tu cuenta está desactivada", "ACCOUNT_DISABLED", 401));
      }

      if (!permissions.some((permission) => can(user.role, permission))) {
        const error = createError("No tenés acceso a esta sección", "FORBIDDEN", 403);
        error.details = { required: permissions, role: user.role };
        return next(error);
      }

      req.user.role = user.role;
      next();
    } catch (error) {
      next(error);
    }
  };
};

/**
 * Para lo que lee cualquier cuenta del panel (la config de la tienda): no pide un
 * permiso puntual, pero sí que la cuenta siga activa. `verifyToken` solo no alcanza:
 * una cuenta desactivada seguía leyendo hasta que vencía su token.
 */
export const requireActiveAccount = requirePermission(...Object.values(PERMISSIONS));
