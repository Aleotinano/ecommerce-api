/**
 * Todo lo que solo LEE órdenes: el historial del cliente, el detalle del admin, el
 * seguimiento por token, el tablero (listado + contadores) y la planilla.
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { hashToken, orderTrackingCutoff } from "../../../shared/utils/tokens.js";
import { ORDER_STATUS_CODES } from "../lib/statuses.js";
import { buildOrdersXlsx, ordersFileName } from "../lib/export.js";
import { buildAdminOrdersWhere, orderItemsInclude } from "../lib/query.js";
import { isCashRegisterOn } from "../../../shared/domain/cash-register.js";
import { startOfDay } from "../../stats/lib/utils.js";

/**
 * Desde cuándo el tablero muestra lo terminado. Con caja, lo resuelve el cierre del
 * turno (archiva) y no hace falta corte. Sin caja —congelada o apagada en el tenant—
 * nada archivaría nunca, así que el tablero muestra lo terminado de hoy.
 */
async function boardTerminalSince(tenantId) {
  const config = await prisma.tenantConfig.findUnique({
    where: { tenantId },
    select: { cashRegisterEnabled: true },
  });
  return isCashRegisterOn(config) ? null : startOfDay(new Date());
}

/** Los días de trabajo del comercio. `undefined` sin config: se trabaja todos. */
export async function getWorkDays({ tenantId }) {
  const config = await prisma.tenantConfig.findUnique({
    where: { tenantId },
    select: { workDays: true },
  });
  return config?.workDays;
}

export async function getAll({ tenantId, userId, status, limit = 10, offset = 0 }) {
  const where = { userId, tenantId };

  if (status) {
    where.status = status;
  }

  return prisma.order.findMany({
    where,
    ...orderItemsInclude,
    orderBy: { createdAt: "desc" },
    take: limit,
    skip: offset,
  });
}

export async function getUserOrderById({ tenantId, userId, orderId }) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, userId, tenantId },
    include: {
      ...orderItemsInclude.include,
      statusHistory: { orderBy: { createdAt: "asc" } },
    },
  });

  if (!order) {
    throw createError("Orden no encontrada", "ORDER_NOT_FOUND", 404);
  }

  return order;
}

/**
 * El pedido detrás de un token de seguimiento (`GET /store/orders/track/:token`).
 *
 * La contraparte sin cuenta de `getUserOrderById`: allá la prueba de que la
 * orden es tuya es la sesión, acá es el token del link. Devuelve exactamente un
 * pedido — **no hay forma de listar los de un mismo teléfono**, y es a
 * propósito: si un token abriera el historial de la persona, un link reenviado
 * a un conocido se convertiría en acceso a todo lo que compró.
 *
 * El `tenantId` va DENTRO del where, no verificado después: un token del tenant
 * A no puede resolver bajo el slug del tenant B.
 *
 * No se filtra por `archivedAt`: el archivado lo sella el cierre del turno de
 * caja, o sea el mismo día del pedido, y filtrar por ahí mataría el link a las
 * pocas horas de haberlo entregado.
 *
 * Un solo 404 para inexistente, de otro tenant y vencido: distinguirlos le
 * contaría a quien prueba tokens cuál de las tres cosas acertó.
 */
export async function getByTrackingToken({ tenantId, token }) {
  const order = await prisma.order.findFirst({
    where: {
      tenantId,
      trackingTokenHash: hashToken(token),
      createdAt: { gte: orderTrackingCutoff() },
    },
    include: {
      ...orderItemsInclude.include,
      statusHistory: { orderBy: { createdAt: "asc" } },
    },
  });

  if (!order) {
    throw createError(
      "No encontramos ese pedido. El link puede haber vencido.",
      "TRACKING_NOT_FOUND",
      404
    );
  }

  return order;
}

/**
 * Detalle de orden para ADMIN/STAFF: no filtra por userId, solo por tenant.
 * Necesario porque las órdenes BOT nacen con userId null (getUserOrderById
 * nunca las encontraría para un admin).
 */
export async function getOrderById({ tenantId, orderId }) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, tenantId },
    include: {
      ...orderItemsInclude.include,
      statusHistory: { orderBy: { createdAt: "asc" } },
      // El repartidor asignado (si hay) y la config del tenant: es lo que
      // necesita el controller para volver a armar el link de wa.me del
      // despacho al recargar el detalle (buildCourierWhatsappBlock).
      courier: { select: { id: true, name: true, phone: true } },
      tenant: { select: { slug: true, config: { select: { currency: true } } } },
    },
  });

  if (!order) {
    throw createError("Orden no encontrada", "ORDER_NOT_FOUND", 404);
  }

  return order;
}

/**
 * El listado del tablero del admin.
 *
 * Trae **la última fila del historial y nada más** (`take: 1`), que es la entrada
 * al estado actual: de ahí sale el `statusChangedAt` con el que el panel mide el
 * semáforo de tiempo. El timeline entero sigue siendo del detalle.
 *
 * Que la última fila SEA la transición vigente lo garantiza que las escrituras de
 * `Order.status` —`updateOrderStatus` y `completeOrderInTx`— crean la fila en la
 * misma transacción que el update.
 */
export async function getUserOrders({
  tenantId,
  status,
  search,
  fulfillmentMethod,
  limit = 10,
  offset = 0,
}) {
  const terminalSince = await boardTerminalSince(tenantId);

  return prisma.order.findMany({
    where: buildAdminOrdersWhere({ tenantId, status, search, fulfillmentMethod, terminalSince }),
    include: {
      user: {
        select: { id: true, username: true },
      },
      courier: {
        select: { id: true, name: true, phone: true },
      },
      tenant: { select: { slug: true } },
      ...orderItemsInclude.include,
      // Va solo acá y no en `orderItemsInclude`: ese include lo comparten el
      // detalle y la planilla, que ya se traen el timeline completo o no lo
      // necesitan.
      statusHistory: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { createdAt: true },
      },
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    skip: offset,
  });
}

/**
 * Las órdenes de un rango, enteras y sin paginar: la fuente de la planilla.
 *
 * Va en orden **cronológico** (al revés que el listado) porque un reporte se
 * lee de la primera a la última, y trae el mismo `include` que el listado —el
 * libro de cobros incluido— para que el motor pueda calcular cuánto entró de
 * cada orden sin una segunda consulta.
 *
 * El tope es una red de contención, no una paginación: sin `from`/`to` esto
 * es "toda la historia del tenant", y una planilla de cien mil filas no la
 * abre nadie. En la práctica el admin pide un día.
 */
export async function getOrdersForExport({ tenantId, status, search, from, to, limit = 5000 }) {
  return prisma.order.findMany({
    // Con las archivadas: la planilla es el día entero, y al cerrar el turno TODO
    // lo terminal de ese día queda archivado. Sin esto, "el Excel de hoy" bajado
    // después del cierre traería solo las órdenes que quedaron abiertas.
    where: buildAdminOrdersWhere({
      tenantId,
      status,
      search,
      from,
      to,
      includeArchived: true,
    }),
    include: {
      user: { select: { id: true, username: true, email: true } },
      ...orderItemsInclude.include,
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
}

/** La planilla del rango: las órdenes con su detalle, lista para descargar. */
export async function exportOrders({ tenantId, status, search, from, to }) {
  const [orders, config] = await Promise.all([
    getOrdersForExport({ tenantId, status, search, from, to }),
    prisma.tenantConfig.findUnique({
      where: { tenantId },
      select: { storeName: true, currency: true },
    }),
  ]);

  const buffer = await buildOrdersXlsx({
    orders,
    range: { from: from ?? null, to: to ?? null },
    storeName: config?.storeName ?? null,
    currency: config?.currency ?? "ARS",
  });

  return { buffer, filename: ordersFileName({ from, to }) };
}

/**
 * Cuántas órdenes hay por estado, para los encabezados del tablero.
 *
 * Va aparte del listado y no como un total en su respuesta porque el tablero
 * pide una tanda POR COLUMNA: el número de "Entregadas 50" no sale de contar
 * lo que se trajo, sino de la base. Comparte el `where` con `getUserOrders`,
 * así una búsqueda no puede filtrar las cards de una forma y contarlas de
 * otra.
 *
 * Va en los contadores y no en el listado porque el tablero pide los contadores
 * UNA vez por carga y el listado una vez POR COLUMNA.
 */
export async function getStatusCounts({ tenantId, search }) {
  const terminalSince = await boardTerminalSince(tenantId);
  const rows = await prisma.order.groupBy({
    by: ["status"],
    where: buildAdminOrdersWhere({ tenantId, search, terminalSince }),
    _count: { _all: true },
  });

  // Todos los códigos presentes aunque no tengan filas: el front no tiene que
  // defenderse de una clave faltante para pintar una columna vacía.
  const counts = Object.fromEntries(
    ORDER_STATUS_CODES.map((code) => [code, 0])
  );
  for (const row of rows) {
    counts[row.status] = row._count._all;
  }

  return counts;
}
