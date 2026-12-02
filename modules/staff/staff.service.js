import prisma from "../../shared/infra/prisma.js";
import { createError } from "../../shared/utils/error.js";
import { hashPassword } from "../../shared/utils/password.js";
import { PANEL_ROLES, STAFF_ROLES } from "../auth/lib/permissions.js";

/**
 * «Personal → Equipo»: las cuentas del panel que da de alta el admin del tenant.
 * No hay registro abierto ni invitación por mail (está apagado): el admin elige la
 * contraseña y se la entrega a mano. Una cuenta no se borra, se desactiva — la
 * nombran cobros, aperturas de caja y entregas marcadas.
 */

const ACCOUNT_SELECT = {
  id: true,
  username: true,
  email: true,
  role: true,
  isActive: true,
};

/**
 * El login del panel busca por email EN TODOS los tenants (`UserModel.login`: el
 * panel no sabe de qué tienda sos hasta que entrás). Dos cuentas del panel con el
 * mismo email harían que una de las dos no pueda entrar nunca, así que el email se
 * valida contra todas, no solo contra las del tenant.
 */
export async function assertPanelEmailAvailable(client, email) {
  const taken = await client.user.findFirst({
    where: { email, role: { in: PANEL_ROLES } },
    select: { id: true },
  });

  if (taken) {
    throw createError("Ya hay una cuenta con ese email", "EMAIL_TAKEN", 409);
  }
}

async function assertUsernameAvailable(client, tenantId, username) {
  const taken = await client.user.findFirst({
    where: { tenantId, username },
    select: { id: true },
  });

  if (taken) {
    throw createError("Ya hay alguien con ese nombre de usuario", "USERNAME_TAKEN", 409);
  }
}

/**
 * Crea una cuenta del panel ya verificada: la da de alta alguien de la casa, no hay
 * mail que confirmar. La usan el alta del equipo y el acceso de un repartidor.
 */
export async function createPanelAccount(client, { tenantId, username, email, password, role }) {
  await assertPanelEmailAvailable(client, email);
  await assertUsernameAvailable(client, tenantId, username);

  return client.user.create({
    data: {
      tenantId,
      username,
      email,
      password: await hashPassword(password),
      role,
      emailVerified: true,
    },
    select: ACCOUNT_SELECT,
  });
}

async function findMember(client, { tenantId, id }) {
  const user = await client.user.findFirst({
    where: { id, tenantId, role: { in: PANEL_ROLES } },
    select: ACCOUNT_SELECT,
  });

  if (!user) {
    throw createError("La cuenta no existe", "STAFF_NOT_FOUND", 404);
  }

  return user;
}

/**
 * Sacarle el rol de Admin o desactivar al último Admin activo deja el tenant sin
 * nadie que pueda dar de alta a otro: nadie más tiene el permiso de Equipo.
 */
async function assertKeepsAnAdmin(client, { tenantId, target, role, isActive }) {
  const staysAdmin = (role ?? target.role) === "ADMIN" && (isActive ?? target.isActive);
  if (target.role !== "ADMIN" || !target.isActive || staysAdmin) return;

  const admins = await client.user.count({
    where: { tenantId, role: "ADMIN", isActive: true },
  });

  if (admins <= 1) {
    throw createError(
      "Es el único administrador activo: dale el rol a otra persona antes",
      "LAST_ADMIN",
      409
    );
  }
}

export const StaffModel = {
  /** El equipo: las cuentas que se gestionan acá. Los repartidores están en su página. */
  list({ tenantId }) {
    return prisma.user.findMany({
      where: { tenantId, role: { in: STAFF_ROLES } },
      select: ACCOUNT_SELECT,
      orderBy: [{ isActive: "desc" }, { username: "asc" }],
    });
  },

  create({ tenantId, username, email, password, role }) {
    return createPanelAccount(prisma, { tenantId, username, email, password, role });
  },

  /**
   * Rol y activa/desactivada. Nadie se cambia el rol ni se desactiva a sí mismo:
   * un Admin que se baja a Cajero por error ya no puede volver a subirse.
   */
  async update({ tenantId, id, role, isActive, actorId }) {
    return prisma.$transaction(async (tx) => {
      const target = await findMember(tx, { tenantId, id });

      if (target.role === "COURIER") {
        throw createError(
          "La cuenta de un repartidor se gestiona desde Repartidores",
          "COURIER_ACCOUNT",
          409
        );
      }

      if (id === actorId) {
        throw createError(
          "No podés cambiarte el rol ni desactivarte a vos mismo",
          "CANNOT_CHANGE_SELF",
          409
        );
      }

      await assertKeepsAnAdmin(tx, { tenantId, target, role, isActive });

      return tx.user.update({
        where: { id },
        data: {
          ...(role !== undefined && { role }),
          ...(isActive !== undefined && { isActive }),
        },
        select: ACCOUNT_SELECT,
      });
    });
  },

  /** La contraseña nueva la elige el admin y la entrega a mano, igual que la del alta. */
  async resetPassword({ tenantId, id, password }) {
    const target = await findMember(prisma, { tenantId, id });

    if (target.role === "COURIER") {
      throw createError(
        "La cuenta de un repartidor se gestiona desde Repartidores",
        "COURIER_ACCOUNT",
        409
      );
    }

    await prisma.user.update({
      where: { id },
      data: { password: await hashPassword(password) },
    });
  },
};
