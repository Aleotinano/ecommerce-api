import { OrderModel } from "../services/orders/index.js";
import { can, PERMISSIONS } from "../modules/auth/permissions.js";
import { OrderReceiptModel } from "../services/orders/receipts.js";
import { staffActor } from "../services/orders/use-cases/delivery.js";
import { evaluateOrder } from "../services/orders/state.js";
import { getStatusMeta } from "../services/orders/statuses.js";
import {
  collectionOf,
  deliveryStateOf,
  publicDeliveryStatus,
} from "../services/orders/delivery-state.js";
import {
  buildOrderWhatsappLink,
  buildCourierWhatsappLink,
} from "../shared/whatsapp-link.js";
import { sendXlsx } from "../shared/xlsx.js";
import { lineSubtotal, roundMoney } from "../shared/price.js";
import { DEFAULT_SALE_UNIT, saleUnitLabel, saleUnitStep } from "../shared/sale-unit.js";
import {
  cleanupUploadedReceipt,
  getUploadedReceiptFile,
} from "../shared/middleware/upload.js";
import { logger } from "../shared/logger.js";
import { serviceBookingOf } from "../shared/service-booking.js";

const log = logger.child({ module: "orders-controller" });

// Estado de la orden según el motor (services/orders/state.js): qué le falta para
// producirse y cómo viene el dinero. Va en las respuestas del backoffice para que
// el panel pueda deshabilitar el botón CON EL MOTIVO en vez de dejar que la
// persona apriete y se coma un 409.
function stateOf(order) {
  const { payment, blockers, canProduce } = evaluateOrder(order);
  return { payment, blockers, canProduce };
}

// El estado público de reparto (PENDING / EN_ROUTE / DELIVERED), el que lee el
// storefront. Sale del mismo `deliveryStateOf` que el tablero, así el cliente y el
// admin no pueden ver cosas distintas. `null` = no aplica (retiro, o cancelada).
function deliveryStatusOf(order) {
  return publicDeliveryStatus(deliveryStateOf(order));
}

// El reparto completo, para el staff: en qué vuelta va, los dos relojes, qué pasó
// en la puerta y cuánto trae el cadete de esta orden. `collect` sale de la misma
// cuenta que después usa la rendición (`collectionOf`), así la suma del tablero es
// la que el backend va a esperar.
function deliveryOf(order) {
  const deliveryState = deliveryStateOf(order);

  return {
    deliveryState,
    deliveryRun: order.deliveryRun
      ? {
          id: order.deliveryRun.id,
          createdAt: order.deliveryRun.createdAt,
          departedAt: order.deliveryRun.departedAt,
          lastEventAt: order.deliveryRun.lastEventAt,
        }
      : null,
    runPosition: order.runPosition,
    attemptFailedAt: order.attemptFailedAt,
    attemptFailedReason: order.attemptFailedReason,
    retryQueuedAt: order.retryQueuedAt,
    deliveredAt: order.deliveredAt,
    deliveredBy: order.deliveredBy,
    deliveredById: order.deliveredById,
    collectedVia: order.collectedVia,
    courierSettlementId: order.courierSettlementId,
    collect: deliveryState ? collectionOf(order) : null,
  };
}

// Cómo se entrega y cómo se paga: el mismo bloque va en casi todas las
// respuestas de orden, así que se arma en un solo lugar.
function fulfillmentOf(order) {
  return {
    fulfillmentMethod: order.fulfillmentMethod,
    deliveryStatus: deliveryStatusOf(order),
    addressText: order.addressText,
    addressLat: order.addressLat,
    addressLng: order.addressLng,
    addressDetails: order.addressDetails,
    addressMapsUrl: order.addressMapsUrl,
    // Snapshot pactado (null = no se cobró envío: PICKUP, tenant sin cobro, o
    // mostrador/bot que el admin todavía no cargó a mano). `itemsSubtotal` es
    // el derivado: `order.total` incluye el envío, así que se resta acá para
    // no tener una tercera columna monetaria en la DB.
    deliveryFee: order.deliveryFee,
    itemsSubtotal: roundMoney(order.total - (order.deliveryFee ?? 0)),
    paymentMethod: order.paymentMethod,
    paymentNote: order.paymentNote,
    cashAmount: order.cashAmount,
    transferAmount: order.transferAmount,
    // Con cuánto abona el cliente. El VUELTO no va acá sino en `payment.cash`
    // (stateOf): es un derivado de lo que todavía falta cobrar, y este bloque
    // guarda lo pactado, no lo calculado.
    cashChangeFor: order.cashChangeFor,
    // Contacto de quien recibe. Va acá —y no solo en el listado— para que la
    // respuesta del review traiga el teléfono recién cargado y el panel lo
    // muestre sin recargar.
    contactPhone: order.contactPhone,
    contactName: order.contactName,
  };
}

// Deep-link de WhatsApp con el pedido redactado (shared/whatsapp-link.js).
// Best-effort, igual que el email de cambio de estado: la orden ya está creada
// y confirmada en DB, así que un problema armando el link no puede tumbar la
// respuesta. Devuelve null si el tenant no tiene un teléfono usable.
function buildWhatsappBlock(order) {
  try {
    return buildOrderWhatsappLink({
      order,
      config: order.tenant?.config ?? {},
    });
  } catch (error) {
    log.error(
      { err: error, orderId: order.id },
      "no se pudo armar el link de WhatsApp del pedido",
    );
    return null;
  }
}

// Best-effort igual que `buildWhatsappBlock`: `null` sin repartidor asignado,
// sin haber intentado nada — no es un error, es el caso normal antes de
// despachar.
function buildCourierWhatsappBlock(order) {
  if (!order.courier) return null;

  try {
    return buildCourierWhatsappLink({
      order,
      courier: order.courier,
      config: order.tenant?.config ?? {},
      // Cuánto cobrar al entregar: CASH → lo que falta del total; MIXED →
      // solo la parte pactada en efectivo; TRANSFER ya confirmada → 0. Es la
      // misma cuenta con la que después se le toma la rendición.
      collect: collectionOf(order).CASH,
    });
  } catch (error) {
    log.error(
      { err: error, orderId: order.id },
      "no se pudo armar el link de WhatsApp del repartidor",
    );
    return null;
  }
}

// En qué unidad está expresada la `cantidad` de la línea. Mismo nombre que en el
// catálogo A PROPÓSITO: el front ya mapea `saleUnit`/`saleUnitLabel` de un producto, y
// dos nombres para el mismo dato terminan diciendo cosas distintas de la misma fila.
// Se lee EN VIVO del producto, sin snapshot — igual que `nombre` e `image` acá abajo.
// El rótulo lo computa la extensión de shared/prisma.js.
function saleUnitOf(item) {
  const unit = item.product?.saleUnit ?? DEFAULT_SALE_UNIT;
  return {
    saleUnit: unit,
    saleUnitLabel: item.product?.saleUnitLabel ?? saleUnitLabel(unit),
    saleUnitStep: item.product?.saleUnitStep ?? saleUnitStep(unit),
  };
}

// Composición de un combo (childItems, ver services/orders/internal/pricing.js)
// para exponer en las respuestas de orden — null si la línea no es un combo.
function comboOf(item) {
  return item.childItems?.length
    ? item.childItems.map((child) => ({
        productId: child.productId,
        variantId: child.variantId,
        nombre: child.product?.name ?? child.variant?.sku,
        cantidad: child.quantity,
        ...saleUnitOf(child),
        attributes: child.variant?.attributes ?? {},
      }))
    : null;
}

/**
 * El pedido tal como lo ve UN CLIENTE, con o sin cuenta.
 *
 * Existe para que haya **un solo lugar** que decida eso. Lo comen las dos puertas
 * del detalle —`getById` (cliente logueado) y `trackByToken` (link de invitado)—
 * y si cada una armara su objeto, la segunda terminaría filtrando un campo que la
 * primera ya había decidido no mostrar.
 *
 * Lo que NO sale de acá, y por qué:
 *
 * - `stateOf` (blockers, canProduce, payment): es del backoffice. Al cliente no
 *   le sirve —ni le corresponde— saber que su pedido espera que alguien lo revise.
 * - `contactPhone` / `contactName`: el link de seguimiento es un portador, así que
 *   quien lo reciba reenviado no tiene por qué llevarse el teléfono de nadie. La
 *   persona ya sabe qué datos dio; verlos repetidos no le suma.
 * - `origin`, `reviewedAt`, `creationContext`, `userId`: interna del negocio.
 *
 * Lo que SÍ sale y conviene tener presente: `timeline[].nota` es texto que escribe
 * el personal (`OrderStatusHistory.note`). Ya se le mostraba al cliente con cuenta
 * y se mantiene igual, pero es la nota que hay que revisar si alguna vez se usa
 * ese campo para comentarios internos.
 */
function customerOrderView(order) {
  // El contacto se saca del bloque de entrega en vez de no pedirlo: así, si
  // mañana `fulfillmentOf` suma un campo, entra solo acá y la decisión de qué
  // ocultar sigue estando escrita en un lugar.
  const { contactPhone, contactName, ...fulfillment } = fulfillmentOf(order);
  void contactPhone;
  void contactName;

  return {
    id: order.id,
    status: order.status,
    paymentStatus: order.paymentStatus,
    ...fulfillment,
    transferConfirmedAt: order.transferConfirmedAt,
    // La seña completa: sin los tres campos, un consumidor del detalle no tiene
    // forma de saber que la orden la lleva ni si está confirmada.
    requiresDeposit: order.requiresDeposit,
    depositAmount: order.depositAmount,
    depositConfirmedAt: order.depositConfirmedAt,
    paymentConfirmedAt: order.paymentConfirmedAt,
    total: order.total,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
    productos: order.orderItems.map((item) => ({
      id: item.id,
      productId: item.productId,
      variantId: item.variantId,
      nombre: item.product?.name ?? item.variant?.sku,
      description: item.product?.description,
      cantidad: item.quantity,
      ...saleUnitOf(item),
      precioUnitario: item.price,
      subtotal: lineSubtotal(item.price, item.quantity),
      attributes: item.variant?.attributes ?? {},
      image: item.variant?.img ?? item.product?.img ?? null,
      note: item.note,
      combo: comboOf(item),
      service: serviceBookingOf(item),
    })),
    timeline: (order.statusHistory ?? []).map((entry) => ({
      estado: entry.toStatus,
      nota: entry.note,
      fecha: entry.createdAt,
      // Campo agregado, no cambiado: distingue el avance que hizo el motor al
      // cumplirse las condiciones del que apretó una persona.
      automatico: entry.trigger === "AUTO",
    })),
  };
}

// Toda acción de reparto contesta lo mismo: la orden con su bloque de entrega y de
// reparto, que es lo que el tablero necesita para repintar la fila sin recargar.
async function respondDelivery(req, res, next, message, action) {
  try {
    const order = await action();

    return res.json({
      message,
      order: {
        id: order.id,
        status: order.status,
        paymentStatus: order.paymentStatus,
        total: order.total,
        ...fulfillmentOf(order),
        ...stateOf(order),
        courier: order.courier ? { id: order.courier.id, name: order.courier.name } : null,
        dispatchedAt: order.dispatchedAt,
        ...deliveryOf(order),
        updatedAt: order.updatedAt,
      },
    });
  } catch (error) {
    next(error);
  }
}

export class OrderController {
  static async create(req, res, next) {
    try {
      // Quién carga la venta no es de quién es: el operador del mostrador no es
      // el cliente.
      const { id: actorId = null } = req.user ?? {};

      // Sin `resolveCartOwner` —solo corre en el storefront— la orden nace sin
      // dueño, igual que las del bot. Cayendo al usuario del token, toda venta
      // de mostrador quedaba a nombre de quien atendía: el panel la mostraba
      // como del admin, `contactName` caía a su username y el teléfono del
      // cliente terminaba guardado en su cuenta.
      const cartOwner = req.cartOwner ?? { userId: null, guestId: null };
      const {
        items,
        fulfillmentMethod,
        addressText,
        addressLat,
        addressLng,
        addressDetails,
        addressMapsUrl,
        paymentMethod,
        paymentNote,
        cashAmount,
        transferAmount,
        cashChangeFor,
        contactPhone,
        contactName,
      } = req.body;

      // Lo setea la ruta del storefront (routes/store/orders.js); una orden cargada
      // por un admin desde el panel queda como ADMIN.
      const origin = req.orderOrigin ?? "ADMIN";

      const order = await OrderModel.create({
        tenantId: req.tenantId,
        cartOwner,
        // Lo único que se pierde al sacar el userId del operador, y hace falta
        // para saber quién cargó cada venta: queda en el historial.
        actorId,
        // Las líneas explícitas son la puerta del mostrador y **solo** de él: por
        // `/store/orders` el pedido tiene que salir del carrito, que es lo único que
        // el cliente pudo llenar pasando por las validaciones de `cart.add`.
        //
        // Esa ruta ya los rechaza con 400 antes de llegar acá
        // (`rejectExplicitItems`, routes/store/orders.js), así que esto es la
        // segunda llave: este controller es compartido y nada garantiza que la
        // próxima ruta que lo monte se acuerde de ponerle el filtro.
        items: origin === "ADMIN" ? items : undefined,
        origin,
        fulfillmentMethod,
        addressText,
        addressLat,
        addressLng,
        addressDetails,
        addressMapsUrl,
        paymentMethod,
        paymentNote,
        cashAmount,
        transferAmount,
        cashChangeFor,
        contactPhone,
        contactName,
      });

      return res.status(201).json({
        message: "Orden creada exitosamente",
        order: {
          id: order.id,
          // El nombre del CLIENTE, nunca el de quien carga: salía del token, así
          // que el mostrador se veía a sí mismo como comprador. Al cliente
          // logueado el service ya le copia su username acá.
          user: order.contactName ?? null,
          origin: order.origin,
          status: order.status,
          paymentStatus: order.paymentStatus,
          ...fulfillmentOf(order),
          total: order.total,
          createdAt: order.createdAt,
          productos: order.orderItems.map((item) => ({
            id: item.id,
            productId: item.productId,
            variantId: item.variantId,
            nombre: item.product?.name ?? item.variant?.sku,
            cantidad: item.quantity,
            ...saleUnitOf(item),
            precio: item.price,
            subtotal: lineSubtotal(item.price, item.quantity),
            attributes: item.variant?.attributes ?? {},
            note: item.note,
            combo: comboOf(item),
            service: serviceBookingOf(item),
          })),
        },
        // Deep-link para que el cliente mande el pedido por WhatsApp. Es la
        // continuación natural del checkout, pero NO es parte del pedido: si
        // el tenant no tiene número cargado o el armado falla, la orden ya
        // está creada y se devuelve igual con whatsapp: null.
        whatsapp: buildWhatsappBlock(order),
        // La credencial de seguimiento, y la ÚNICA vez que existe en claro: en
        // la base vive el hash. Va afuera de `order` a propósito —no es un campo
        // del pedido, es el secreto que después deja volver a verlo— y es null
        // en las órdenes que no salieron de la tienda (mostrador, bot).
        tracking: order.trackingToken ? { token: order.trackingToken } : null,
      });
    } catch (error) {
      next(error);
    }
  }

  static async getAll(req, res, next) {
    try {
      const { id } = req.user;
      const { status, limit, offset } = req.search ?? {};

      const orders = await OrderModel.getAll({
        tenantId: req.tenantId,
        userId: id,
        status,
        limit,
        offset,
      });

      const formattedOrders = orders.map((order) => ({
        id: order.id,
        status: order.status,
        paymentStatus: order.paymentStatus,
        total: order.total,
        createdAt: order.createdAt,
        productos: order.orderItems.map((item) => ({
          id: item.id,
          productId: item.productId,
          variantId: item.variantId,
          nombre: item.product?.name ?? item.variant?.sku,
          cantidad: item.quantity,
          ...saleUnitOf(item),
          precio: item.price,
          attributes: item.variant?.attributes ?? {},
          note: item.note,
          combo: comboOf(item),
          service: serviceBookingOf(item),
        })),
      }));

      return res.json({ orders: formattedOrders });
    } catch (error) {
      next(error);
    }
  }

  static async getUserOrders(req, res, next) {
    try {
      const { status, search, fulfillmentMethod, limit, offset } = req.search;

      const orders = await OrderModel.getUserOrders({
        tenantId: req.tenantId,
        status,
        search,
        fulfillmentMethod,
        limit,
        offset,
      });

      const formattedOrders = orders.map((order) => ({
        id: order.id,
        // Las órdenes del bot no tienen usuario registrado: usuario queda null y
        // el cliente se identifica por contactName/contactPhone.
        usuario: order.user
          ? { id: order.user.id, username: order.user.username }
          : null,
        origin: order.origin,
        contactName: order.contactName,
        contactPhone: order.contactPhone,
        reviewedAt: order.reviewedAt,
        requiresDeposit: order.requiresDeposit,
        depositAmount: order.depositAmount,
        // Sin esto el panel no puede distinguir una seña confirmada de una
        // pendiente: la respuesta de confirm-deposit sí lo trae, así que la
        // orden se mostraba bien hasta el siguiente fetch y ahí "se
        // desconfirmaba" sola.
        depositConfirmedAt: order.depositConfirmedAt,
        status: order.status,
        paymentStatus: order.paymentStatus,
        ...fulfillmentOf(order),
        ...stateOf(order),
        courier: order.courier
          ? { id: order.courier.id, name: order.courier.name }
          : null,
        dispatchedAt: order.dispatchedAt,
        ...deliveryOf(order),
        transferConfirmedAt: order.transferConfirmedAt,
        paymentConfirmedAt: order.paymentConfirmedAt,
        // Cuántos comprobantes tiene, no cuáles: alcanza para badgear la fila
        // ("hay algo para revisar") sin emitir una URL firmada por archivo en cada
        // listado. Las filas salen por GET /:id/receipts.
        receiptsCount: order._count?.receipts ?? 0,
        total: order.total,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        // Desde cuándo la orden está en el estado en el que está: el reloj del
        // semáforo del tablero (`orderSlaTargets` en la config del tenant). Ninguno
        // de los otros dos timestamps sirve para eso — `createdAt` es la edad TOTAL
        // de la orden, así que una que entró a la mañana se pinta roja apenas la
        // mueven de columna; y `updatedAt` lo corre cualquier edición
        // administrativa (confirmar una transferencia, cargar un comprobante), o
        // sea que un trámite de dinero "resetea" el reloj de producción.
        //
        // El fallback a `createdAt` casi nunca aplica: toda orden nace con su fila
        // "Pedido creado". Cubre las sembradas a mano sin historial.
        statusChangedAt: order.statusHistory?.[0]?.createdAt ?? order.createdAt,
        productos: order.orderItems.map((item) => ({
          id: item.id,
          productId: item.productId,
          variantId: item.variantId,
          nombre: item.product?.name ?? item.variant?.sku,
          cantidad: item.quantity,
          ...saleUnitOf(item),
          precio: item.price,
          // Mismo detalle de línea que el endpoint de detalle: el panel del admin
          // trabaja sobre esta lista, y sin imagen ni subtotal no puede mostrar
          // la ficha del producto al revisar el pedido.
          subtotal: lineSubtotal(item.price, item.quantity),
          image: item.variant?.img ?? item.product?.img ?? null,
          attributes: item.variant?.attributes ?? {},
          note: item.note,
          combo: comboOf(item),
          service: serviceBookingOf(item),
        })),
      }));

      return res.json({ orders: formattedOrders });
    } catch (error) {
      next(error);
    }
  }

  /**
   * Cuántas órdenes hay por estado: los encabezados del tablero del admin.
   * Respeta la misma búsqueda que el listado; `status`, `limit` y `offset` del
   * query no aplican acá y se ignoran.
   */
  /**
   * La planilla de órdenes del rango. El admin la pide para el día de hoy; el
   * endpoint acepta cualquier `from`/`to` (y los mismos `status`/`search` del
   * listado) porque el filtro es el del listado, no uno propio.
   */
  static async exportOrders(req, res, next) {
    try {
      const { buffer, filename } = await OrderModel.exportOrders({
        tenantId: req.tenantId,
        ...req.search,
      });

      return sendXlsx(res, buffer, filename);
    } catch (error) {
      next(error);
    }
  }

  static async getStatusCounts(req, res, next) {
    try {
      const { search } = req.search;

      const counts = await OrderModel.getStatusCounts({
        tenantId: req.tenantId,
        search,
      });

      return res.json({ counts });
    } catch (error) {
      next(error);
    }
  }

  static async getById(req, res, next) {
    try {
      const { id: userId, role } = req.user;
      const { id: orderId } = req.params;

      const isStaff = !req.customerViewOnly && can(role, PERMISSIONS.ORDENES);

      // Quien ve Órdenes puede ver cualquier orden del tenant (incluidas las BOT,
      // que nacen con userId null); el resto solo su propia orden.
      const order = isStaff
        ? await OrderModel.getOrderById({ tenantId: req.tenantId, orderId })
        : await OrderModel.getUserOrderById({
            tenantId: req.tenantId,
            userId,
            orderId,
          });

      // El staff ve lo mismo que el cliente MÁS el contacto, el estado del
      // motor y el despacho; el cliente, solo `customerOrderView`.
      return res.json({
        order: isStaff
          ? {
              ...customerOrderView(order),
              contactPhone: order.contactPhone,
              contactName: order.contactName,
              ...stateOf(order),
              courier: order.courier
                ? { id: order.courier.id, name: order.courier.name }
                : null,
              dispatchedAt: order.dispatchedAt,
              ...deliveryOf(order),
              // El botón sigue ahí después de recargar el panel, sin tener
              // que despachar de nuevo — null si todavía no hay repartidor.
              courierWhatsapp: buildCourierWhatsappBlock(order),
            }
          : customerOrderView(order),
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * Seguimiento de un pedido SIN CUENTA (`GET /store/orders/track/:token`).
   *
   * La única lectura de orden que no pide sesión: el token del link es la
   * credencial, y abre exactamente un pedido. Existe porque el storefront de
   * tenant se compra siempre como invitado, y hasta acá lo único que la persona
   * veía de su pedido era la respuesta del POST guardada en su navegador.
   *
   * Emite el MISMO objeto que ve un cliente logueado (`customerOrderView`): que
   * el pedido se vea distinto según por dónde se entró sería un error, no una
   * medida de seguridad.
   */
  static async trackByToken(req, res, next) {
    try {
      const order = await OrderModel.getByTrackingToken({
        tenantId: req.tenantId,
        token: req.params.token,
      });

      return res.json({ order: customerOrderView(order) });
    } catch (error) {
      next(error);
    }
  }

  static async update(req, res, next) {
    try {
      const { id: orderId } = req.params;
      const { status, note } = req.body;

      const order = await OrderModel.updateOrderStatus({
        tenantId: req.tenantId,
        orderId,
        status,
        changedById: req.user.id,
        note,
      });

      return res.json({
        // Del catálogo, no de una tabla local: el texto de un estado se escribe
        // una sola vez (services/orders/statuses.js).
        message: `Orden ${getStatusMeta(status).admin.message} exitosamente`,
        order: {
          id: order.id,
          status: order.status,
          paymentStatus: order.paymentStatus,
          total: order.total,
          ...stateOf(order),
          updatedAt: order.updatedAt,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  static async review(req, res, next) {
    try {
      const { id: orderId } = req.params;
      const {
        items,
        fulfillmentMethod,
        addressText,
        addressLat,
        addressLng,
        addressDetails,
        addressMapsUrl,
        deliveryFee,
        paymentMethod,
        paymentNote,
        cashAmount,
        transferAmount,
        contactPhone,
        contactName,
      } = req.body ?? {};

      const order = await OrderModel.reviewOrder({
        tenantId: req.tenantId,
        orderId,
        reviewedById: req.user.id,
        items: items ?? null,
        fulfillment: {
          fulfillmentMethod,
          addressText,
          addressLat,
          addressLng,
          addressDetails,
          addressMapsUrl,
          deliveryFee,
          paymentMethod,
          paymentNote,
          cashAmount,
          transferAmount,
          contactPhone,
          contactName,
        },
      });

      return res.json({
        message: "Orden revisada exitosamente",
        order: {
          id: order.id,
          // Ojo: la revisión puede haber destrabado la orden y dejarla ya en
          // PROCESSING (avance automático, ver services/orders/state.js). El
          // panel tiene que pintar lo que viene acá, no asumir que sigue en
          // PENDING.
          status: order.status,
          paymentStatus: order.paymentStatus,
          ...fulfillmentOf(order),
          ...stateOf(order),
          total: order.total,
          requiresDeposit: order.requiresDeposit,
          depositAmount: order.depositAmount,
          // No es un campo de la orden: es un aviso de ESTE review cuando no
          // se pudo recotizar el envío solo (fuera de zona, o sin escalones
          // cargados) — ver services/orders/use-cases/review.js. `null` en el
          // resto de las respuestas de orden, que no pasan por acá.
          deliveryWarning: order.deliveryWarning ?? null,
          reviewedAt: order.reviewedAt,
          updatedAt: order.updatedAt,
          productos: order.orderItems.map((item) => ({
            id: item.id,
            productId: item.productId,
            variantId: item.variantId,
            nombre: item.product?.name ?? item.variant?.sku,
            cantidad: item.quantity,
            ...saleUnitOf(item),
            precio: item.price,
            subtotal: lineSubtotal(item.price, item.quantity),
            attributes: item.variant?.attributes ?? {},
            note: item.note,
            combo: comboOf(item),
            service: serviceBookingOf(item),
          })),
        },
      });
    } catch (error) {
      next(error);
    }
  }

  static async dispatch(req, res, next) {
    try {
      const { id: orderId } = req.params;
      const { courierId } = req.body;

      const { order, courier } = await OrderModel.dispatchOrder({
        tenantId: req.tenantId,
        orderId,
        courierId,
        actorId: req.user.id,
      });

      return res.json({
        message: "Orden despachada",
        order: {
          id: order.id,
          courier: { id: courier.id, name: courier.name },
          dispatchedAt: order.dispatchedAt,
          ...deliveryOf(order),
          // El admin lo aprieta para mandarle el pedido al repartidor. `null`
          // si el teléfono del repartidor no normaliza — no puede tumbar el
          // despacho, que ya quedó registrado.
          courierWhatsapp: buildCourierWhatsappBlock(order),
        },
      });
    } catch (error) {
      next(error);
    }
  }

  static async markFailed(req, res, next) {
    await respondDelivery(req, res, next, "Quedó marcado que no estaba", () =>
      OrderModel.markFailed({
        tenantId: req.tenantId,
        orderId: req.params.id,
        reason: req.body?.reason ?? null,
        actor: staffActor(req.user.id),
      }),
    );
  }

  static async retry(req, res, next) {
    await respondDelivery(req, res, next, "Va al final de la vuelta", () =>
      OrderModel.queueRetry({
        tenantId: req.tenantId,
        orderId: req.params.id,
        actor: staffActor(req.user.id),
      }),
    );
  }

  static async postpone(req, res, next) {
    await respondDelivery(req, res, next, "Queda para la próxima salida", () =>
      OrderModel.postponeDelivery({
        tenantId: req.tenantId,
        orderId: req.params.id,
        actor: staffActor(req.user.id),
      }),
    );
  }

  static async markDelivered(req, res, next) {
    await respondDelivery(req, res, next, "Entrega registrada", () =>
      OrderModel.markDelivered({
        tenantId: req.tenantId,
        orderId: req.params.id,
        channel: req.body?.channel,
        actor: staffActor(req.user.id),
      }),
    );
  }

  static async undoDelivery(req, res, next) {
    await respondDelivery(req, res, next, "La entrega se deshizo", () =>
      OrderModel.undoDelivery({
        tenantId: req.tenantId,
        orderId: req.params.id,
        actor: staffActor(req.user.id),
      }),
    );
  }

  static async updateLocation(req, res, next) {
    await respondDelivery(req, res, next, "Ubicación actualizada", () =>
      OrderModel.updateLocation({
        tenantId: req.tenantId,
        orderId: req.params.id,
        addressMapsUrl: req.body.addressMapsUrl,
      }),
    );
  }

  static async confirmDeposit(req, res, next) {
    try {
      const { id: orderId } = req.params;

      const order = await OrderModel.confirmDeposit({
        tenantId: req.tenantId,
        orderId,
        confirmedById: req.user.id,
        channel: req.body.channel,
      });

      return res.json({
        message: "Seña confirmada exitosamente",
        order: {
          id: order.id,
          status: order.status,
          paymentStatus: order.paymentStatus,
          total: order.total,
          depositAmount: order.depositAmount,
          depositConfirmedAt: order.depositConfirmedAt,
          ...stateOf(order),
          updatedAt: order.updatedAt,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * Confirma la transferencia y, opcionalmente, adjunta el comprobante en el mismo
   * request (multipart con el campo `receipt`). Sigue aceptando JSON puro: quien
   * ya venía llamando a este endpoint no se entera del cambio.
   *
   * El archivo se sube ANTES de la transacción del cobro —red adentro de una
   * transacción es veneno—, así que si `confirmTransfer` falla después
   * (`TRANSFER_ALREADY_CONFIRMED`, por ejemplo) hay que borrar el comprobante
   * recién creado: mismo patrón que el rollback de imagen en modules/catalog/products/products.controller.js.
   */
  static async confirmTransfer(req, res, next) {
    const uploadedFile = getUploadedReceiptFile(req);
    let receipt = null;

    try {
      const { id: orderId } = req.params;
      const receiptIds = [...(req.body.receiptIds ?? [])];

      if (uploadedFile) {
        receipt = await OrderReceiptModel.addReceipt({
          tenantId: req.tenantId,
          orderId,
          file: uploadedFile,
          uploadedById: req.user.id,
          note: req.body.note ?? null,
        });
        receiptIds.push(receipt.id);
      }

      const order = await OrderModel.confirmTransfer({
        tenantId: req.tenantId,
        orderId,
        confirmedById: req.user.id,
        amount: req.body.amount,
        receiptIds,
      });

      return res.json({
        message: "Transferencia confirmada exitosamente",
        order: {
          id: order.id,
          status: order.status,
          paymentMethod: order.paymentMethod,
          // Desde el libro de cobros, confirmar una transferencia SÍ mueve el
          // estado de pago (antes solo sellaba la fecha), así que la respuesta
          // tiene que traerlo o el panel se queda con el valor viejo.
          paymentStatus: order.paymentStatus,
          total: order.total,
          transferConfirmedAt: order.transferConfirmedAt,
          ...stateOf(order),
          updatedAt: order.updatedAt,
        },
        receiptId: receipt?.id ?? null,
      });
    } catch (error) {
      // La confirmación falló pero el comprobante ya está arriba: se borra, si no
      // queda un archivo con el CBU de alguien colgado de una orden que nunca se
      // confirmó y sin nada en la respuesta que lo mencione.
      if (receipt) {
        await OrderReceiptModel.removeReceipt({
          tenantId: req.tenantId,
          orderId: req.params.id,
          receiptId: receipt.id,
          deletedById: req.user.id,
        }).catch(() => {});
      }
      next(error);
    } finally {
      await cleanupUploadedReceipt(req).catch(() => {});
    }
  }

  /** Adjunta un comprobante SIN confirmar nada (ver services/orders/receipts.js). */
  static async addReceipt(req, res, next) {
    try {
      const receipt = await OrderReceiptModel.addReceipt({
        tenantId: req.tenantId,
        orderId: req.params.id,
        file: getUploadedReceiptFile(req),
        uploadedById: req.user.id,
        note: req.body.note ?? null,
      });

      const receipts = await OrderReceiptModel.listReceipts({
        tenantId: req.tenantId,
        orderId: req.params.id,
      });

      return res.status(201).json({
        message: "Comprobante adjuntado exitosamente",
        receipt: receipts.find((r) => r.id === receipt.id) ?? null,
      });
    } catch (error) {
      next(error);
    } finally {
      await cleanupUploadedReceipt(req).catch(() => {});
    }
  }

  static async getReceipts(req, res, next) {
    try {
      const receipts = await OrderReceiptModel.listReceipts({
        tenantId: req.tenantId,
        orderId: req.params.id,
      });

      return res.json({ receipts });
    } catch (error) {
      next(error);
    }
  }

  static async removeReceipt(req, res, next) {
    try {
      await OrderReceiptModel.removeReceipt({
        tenantId: req.tenantId,
        orderId: req.params.id,
        receiptId: req.params.receiptId,
        deletedById: req.user.id,
      });

      return res.status(204).send();
    } catch (error) {
      next(error);
    }
  }

  static async confirmPayment(req, res, next) {
    try {
      const { id: orderId } = req.params;

      const order = await OrderModel.confirmPayment({
        tenantId: req.tenantId,
        orderId,
        confirmedById: req.user.id,
        channel: req.body.channel,
      });

      return res.json({
        message: "Pago confirmado exitosamente",
        order: {
          id: order.id,
          status: order.status,
          paymentStatus: order.paymentStatus,
          total: order.total,
          paymentConfirmedAt: order.paymentConfirmedAt,
          ...stateOf(order),
          updatedAt: order.updatedAt,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  // Alta directa en el libro de cobros. Es la vía general —los tres confirm-*
  // son atajos— y la única forma de registrar un pago parcial a cuenta o una
  // devolución.
  static async registerPayment(req, res, next) {
    try {
      const { id: orderId } = req.params;
      const { kind, channel, amount, note } = req.body;

      const order = await OrderModel.registerPayment({
        tenantId: req.tenantId,
        orderId,
        kind,
        channel,
        amount,
        note,
        actorId: req.user.id,
      });

      return res.status(201).json({
        message:
          kind === "REFUND"
            ? "Devolución registrada exitosamente"
            : "Cobro registrado exitosamente",
        order: {
          id: order.id,
          status: order.status,
          paymentStatus: order.paymentStatus,
          total: order.total,
          ...stateOf(order),
          updatedAt: order.updatedAt,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  static async getPayments(req, res, next) {
    try {
      const { id: orderId } = req.params;

      const { payments, summary, pending } = await OrderModel.getPayments({
        tenantId: req.tenantId,
        orderId,
      });

      return res.json({
        payments: payments.map((entry) => ({
          id: entry.id,
          kind: entry.kind,
          channel: entry.channel,
          monto: entry.amount,
          note: entry.note,
          confirmedById: entry.confirmedById,
          confirmedAt: entry.confirmedAt,
          // La transferencia de Mercado Pago que originó la fila, o null si el
          // cobro lo confirmó una persona sin movimiento detrás.
          movement: entry.movement ?? null,
        })),
        payment: summary,
        // Cuánto falta por cada vía. Es lo que el panel necesita para proponer un
        // monto al cobrar, sin que nadie lo calcule a mano.
        pending,
      });
    } catch (error) {
      next(error);
    }
  }
}
