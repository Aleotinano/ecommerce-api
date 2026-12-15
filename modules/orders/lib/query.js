/**
 * Fragmentos de consulta compartidos por todo el dominio: el `where` del listado
 * del backoffice y el `include` con el que se arma una orden completa. Viven acá
 * y no en cada caso de uso porque son justamente lo que NO puede diferir entre el
 * listado, los contadores, el detalle y la planilla.
 */

import { TERMINAL_STATUSES } from "./state.js";

/**
 * Cancelada con plata adentro: hay que devolverla. `paymentStatus` es el cache del
 * libro, y pasa a `REFUNDED` cuando se devolvió todo.
 */
const REFUND_DUE = {
  status: "CANCELLED",
  paymentStatus: { in: ["APPROVED", "PAID_IN_FULL", "DEPOSIT_PAID"] },
};

/**
 * El `where` del listado del backoffice, en un solo lugar: lo usan el listado
 * (`getUserOrders`), el contador por estado (`getStatusCounts`) y la planilla
 * (`getOrdersForExport`). Separarlos sería aceptar que una búsqueda muestre un
 * conjunto de órdenes, cuente otro y exporte un tercero.
 *
 * `from`/`to` los manda solo el export: el listado y los contadores no filtran
 * por fecha (ver `orderExportQuery` en modules/orders/orders.schema.js).
 *
 * `includeArchived` es **false por defecto** a propósito: el tablero muestra el día
 * en curso, y lo archivado es justamente lo que ya no tiene que estorbar ahí. La
 * única que lo pide en `true` es la planilla — un reporte de un día que se saltee
 * las órdenes archivadas de ese día sale vacío.
 *
 * `terminalSince`: sin caja, nada archiva (el archivado lo dispara el cierre del
 * turno). Con esto el tablero corta solo por día: lo entregado o cancelado antes de
 * `terminalSince` deja de verse. Lo abierto se ve siempre, por viejo que sea: que
 * se vea viejo es la alarma de un pedido olvidado.
 *
 * Una cancelada con plata por devolver no la saca ninguno de los dos cortes: el
 * tablero es el único lugar donde alguien la ve.
 */
export function buildAdminOrdersWhere({
  tenantId,
  status,
  search,
  fulfillmentMethod,
  from,
  to,
  includeArchived = false,
  terminalSince = null,
}) {
  const where = { tenantId };

  if (!includeArchived) {
    const onBoard = { archivedAt: null };

    if (terminalSince) {
      onBoard.OR = [
        { status: { notIn: TERMINAL_STATUSES } },
        { updatedAt: { gte: terminalSince } },
      ];
    }

    where.AND = [{ OR: [onBoard, REFUND_DUE] }];
  }

  if (status) {
    where.status = status;
  }

  if (fulfillmentMethod) {
    where.fulfillmentMethod = fulfillmentMethod;
  }

  if (from || to) {
    where.createdAt = {
      ...(from && { gte: from }),
      ...(to && { lte: to }),
    };
  }

  if (search) {
    where.OR = [
      { user: { username: { contains: search, mode: "insensitive" } } },
      // Buscar solo por cuenta dejaba fuera a casi todos los pedidos: invitado,
      // bot y mostrador nacen sin dueño, y el nombre del cliente vive acá. El
      // teléfono se guarda normalizado, así que un `contains` encuentra igual al
      // que tipea los últimos dígitos.
      { contactName: { contains: search, mode: "insensitive" } },
      { contactPhone: { contains: search } },
      {
        orderItems: {
          some: {
            product: { name: { contains: search, mode: "insensitive" } },
          },
        },
      },
    ];
  }

  return where;
}

/** Lo que el tablero necesita de una vuelta: sus dos relojes y si salió. */
const DELIVERY_RUN_SELECT = {
  id: true,
  courierId: true,
  createdAt: true,
  departedAt: true,
  lastEventAt: true,
};

// Solo trae las filas "padre" (líneas normales + línea de cada combo comprado)
// con sus hijos anidados (componentes elegidos dentro de un combo, price=0 —
// el cobro ya está en el padre). Ver docs/servicios/dominio/Combos.md.
export const orderItemsInclude = {
  include: {
    orderItems: {
      where: { parentItemId: null },
      include: {
        product: true,
        variant: true,
        childItems: {
          include: {
            product: true,
            variant: true,
          },
        },
      },
    },
    // El libro de cobros viaja con la orden en todas partes: es lo que le permite
    // al motor (modules/orders/lib/state.js) responder con montos reales en vez de
    // estimar desde los sellos. Son pocas filas por orden — el costo es marginal
    // al lado de tener que recordar incluirlo en cada query.
    payments: { orderBy: { confirmedAt: "asc" } },
    // Solo el CONTEO de comprobantes vivos, no las filas: alcanza para que el
    // motor diga "hay 2 comprobantes sin revisar" en el blocker de transferencia, y
    // las filas (con su URL firmada, que hay que emitir de nuevo cada vez) solo se
    // traen cuando alguien pide el detalle. Ver modules/orders/order-receipts.service.js.
    _count: { select: { receipts: { where: { deletedAt: null } } } },
    // Sin la vuelta no se sabe si el pedido salió, y `deliveryStateOf` falla en vez
    // de adivinar. Va en el include compartido por el mismo motivo que el libro:
    // el estado de reparto viaja en toda respuesta de orden, incluida la del cliente.
    deliveryRun: { select: DELIVERY_RUN_SELECT },
  },
};
