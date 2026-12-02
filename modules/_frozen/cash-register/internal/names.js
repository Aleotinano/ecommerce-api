import prisma from "../../../../shared/infra/prisma.js";
import { MOVEMENT_ORDER_SELECT } from "./constants.js";

/** `{id, username}` de un set de ids de usuario, como Map. */
async function usersByIds(ids) {
  if (ids.size === 0) return new Map();

  const users = await prisma.user.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, username: true },
  });

  return new Map(users.map((user) => [user.id, user.username]));
}

/** Nombres de los usuarios de un turno (abrió, cerró, cargó cada movimiento).
 * `openedById` y compañía son enteros SIN FK: se resuelven a mano. */
export async function resolveUserNames(sessions) {
  const ids = new Set();

  for (const session of [].concat(sessions)) {
    for (const id of [session.openedById, session.closedById]) {
      if (id != null) ids.add(id);
    }
    for (const movement of session.movements ?? []) {
      if (movement.createdById != null) ids.add(movement.createdById);
    }
  }

  return usersByIds(ids);
}

/** Movimientos con nombre en vez de id, para el título de la fila del panel.
 * `order` sale `null` con `orderId` presente si la orden se borró (no hay FK). */
export async function decorateMovements(movements) {
  const userIds = new Set();
  const orderIds = new Set();

  for (const movement of movements) {
    if (movement.createdById != null) userIds.add(movement.createdById);
    if (movement.orderId != null) orderIds.add(movement.orderId);
  }

  const [userNames, orderRows] = await Promise.all([
    usersByIds(userIds),
    orderIds.size === 0
      ? []
      : prisma.order.findMany({
          where: { id: { in: [...orderIds] } },
          select: MOVEMENT_ORDER_SELECT,
        }),
  ]);

  const orders = new Map(orderRows.map((order) => [order.id, order]));

  return movements.map((movement) => ({
    ...movement,
    createdByName:
      movement.createdById != null ? (userNames.get(movement.createdById) ?? null) : null,
    order: movement.orderId != null ? (orders.get(movement.orderId) ?? null) : null,
  }));
}
