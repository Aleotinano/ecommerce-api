/**
 * Piezas de escritura de las vueltas de reparto, compartidas por el despacho, las
 * acciones de la puerta y la rendición. Todas corren en la `tx` del caller.
 */
import { Prisma } from "../../../generated/prisma/index.js";

/**
 * Serializa todo lo que toca las vueltas de UN cadete. Sin esto, dos asignaciones
 * simultáneas buscan su vuelta «por salir», no la encuentran, y las dos la crean:
 * la segunda choca con el índice único parcial y Postgres aborta la transacción
 * entera, que no se puede recuperar desde adentro.
 */
export async function lockCourier(tx, courierId) {
  await tx.$queryRaw`SELECT "id" FROM "Courier" WHERE "id" = ${courierId} FOR UPDATE`;
}

/**
 * Bloquea las órdenes antes de leerlas: la lectura que sigue ya ve lo último
 * confirmado, y un doble click o dos pestañas no pueden entregar, rendir o cobrar
 * dos veces lo mismo.
 */
export async function lockOrders(tx, tenantId, orderIds) {
  if (!orderIds.length) return;
  // Con el tenant en el WHERE: los ids pueden venir del request, y un id ajeno no
  // tiene por qué dejar bloqueada una fila de otra tienda mientras dura la tx.
  await tx.$queryRaw`SELECT "id" FROM "Order" WHERE "tenantId" = ${tenantId} AND "id" IN (${Prisma.join(orderIds)}) FOR UPDATE`;
}

/** La vuelta «por salir» del cadete, creándola si no hay. Pedir `lockCourier` antes. */
export async function pendingRunFor(tx, { tenantId, courierId, actorId = null }) {
  const existing = await tx.deliveryRun.findFirst({
    where: { tenantId, courierId, departedAt: null },
  });
  if (existing) return existing;

  return tx.deliveryRun.create({
    data: { tenantId, courierId, createdById: actorId },
  });
}

/** Al final de la vuelta: una parada nueva, un reintento o un pedido que se pasa. */
export async function nextPosition(tx, runId) {
  const { _max } = await tx.order.aggregate({
    where: { deliveryRunId: runId },
    _max: { runPosition: true },
  });
  return (_max.runPosition ?? 0) + 1;
}

/** Algo pasó en la vuelta: corre el reloj de «Sin novedades». */
export function touchRun(tx, runId, at = new Date()) {
  return tx.deliveryRun.update({ where: { id: runId }, data: { lastEventAt: at } });
}
