import { OrderModel } from "./orders.service.js";
import { can, PERMISSIONS } from "../auth/lib/permissions.js";
import { getStatusMeta } from "./lib/statuses.js";
import { sendXlsx } from "../../shared/utils/xlsx.js";
import { lineSubtotal } from "../../shared/domain/price.js";
import { serviceBookingOf } from "../../shared/domain/service-booking.js";
import { estimateReady, prepTimeOf } from "../../shared/domain/prep-time.js";
import {
  buildCourierWhatsappBlock,
  buildWhatsappBlock,
  comboOf,
  customerOrderView,
  deliveryOf,
  fulfillmentOf,
  readyOf,
  saleUnitOf,
  stateOf,
  trackingUrlOf,
} from "./lib/order-view.js";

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

      // Lo setea la ruta del storefront (modules/orders/store-orders.routes.js); una orden cargada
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
        // (`rejectExplicitItems`, modules/orders/store-orders.routes.js), así que esto es la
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
          ...readyOf(order),
          deliveryWarning: order.deliveryWarning ?? null,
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
        // La credencial de seguimiento en claro: en la base vive el hash. Va afuera de `order` a propósito —no es un campo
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
        ...readyOf(order),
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
      const workDays = await OrderModel.getWorkDays({ tenantId: req.tenantId });

      const formattedOrders = orders.map((order) => ({
        id: order.id,
        // Las órdenes del bot no tienen usuario registrado: usuario queda null y
        // el cliente se identifica por contactName/contactPhone.
        usuario: order.user
          ? { id: order.user.id, username: order.user.username }
          : null,
        origin: order.origin,
        // La charla con el bot de la que salió el pedido: quien lo revisa necesita
        // ver qué pidió el cliente con sus palabras. Solo las órdenes BOT la tienen.
        creationContext: order.creationContext,
        contactName: order.contactName,
        contactPhone: order.contactPhone,
        trackingUrl: trackingUrlOf(order),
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
        ...readyOf(order),
        // Lo que el panel propone al preparar: quien lo acepta ve la fecha antes de
        // prometerla.
        suggestedReady:
          order.status === "NEW" ? estimateReady(prepTimeOf(order), { workDays }) : null,
        ...stateOf(order),
        courier: order.courier
          ? { id: order.courier.id, name: order.courier.name }
          : null,
        dispatchedAt: order.dispatchedAt,
        ...deliveryOf(order),
        transferConfirmedAt: order.transferConfirmedAt,
        paymentConfirmedAt: order.paymentConfirmedAt,
        total: order.total,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        // Desde cuándo la orden está en el estado en el que está: el reloj del
        // semáforo del tablero (`orderSlaTargets` en la config del tenant). Ninguno
        // de los otros dos timestamps sirve para eso — `createdAt` es la edad TOTAL
        // de la orden, así que una que entró a la mañana se pinta roja apenas la
        // mueven de columna; y `updatedAt` lo corre cualquier edición
        // administrativa (confirmar una transferencia), o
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
              trackingUrl: trackingUrlOf(order),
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

  static async updateContact(req, res, next) {
    try {
      const { token, id: orderId } = req.params;

      const order = await OrderModel.updateContactPhone({
        tenantId: req.tenantId,
        token,
        orderId,
        userId: req.user?.id,
        contactPhone: req.body.contactPhone,
      });

      return res.json({ order: customerOrderView(order) });
    } catch (error) {
      next(error);
    }
  }

  static async update(req, res, next) {
    try {
      const { id: orderId } = req.params;
      const { status, note, estimatedReady, channel } = req.body;

      const order = await OrderModel.updateOrderStatus({
        tenantId: req.tenantId,
        orderId,
        status,
        changedById: req.user.id,
        note,
        estimatedReady,
        channel,
      });

      return res.json({
        // Del catálogo, no de una tabla local: el texto de un estado se escribe
        // una sola vez (modules/orders/lib/statuses.js).
        message: `Orden ${getStatusMeta(status).admin.message} exitosamente`,
        order: {
          id: order.id,
          status: order.status,
          statusChangedAt: order.statusChangedAt,
          paymentStatus: order.paymentStatus,
          total: order.total,
          ...stateOf(order),
          ...readyOf(order),
          updatedAt: order.updatedAt,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  static async updateEstimatedReady(req, res, next) {
    try {
      const order = await OrderModel.updateEstimatedReady({
        tenantId: req.tenantId,
        orderId: req.params.id,
        estimatedReady: req.body.estimatedReady,
      });

      return res.json({
        message: "Fecha actualizada",
        order: { id: order.id, ...readyOf(order), updatedAt: order.updatedAt },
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
        cashChangeFor,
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
          cashChangeFor,
          contactPhone,
          contactName,
        },
      });

      return res.json({
        message: "Orden revisada exitosamente",
        order: {
          id: order.id,
          status: order.status,
          paymentStatus: order.paymentStatus,
          ...fulfillmentOf(order),
          ...stateOf(order),
          total: order.total,
          requiresDeposit: order.requiresDeposit,
          depositAmount: order.depositAmount,
          // No es un campo de la orden: es un aviso de ESTE review cuando no
          // se pudo recotizar el envío solo (fuera de zona, o sin escalones
          // cargados) — ver modules/orders/use-cases/review.js. `null` en el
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
            image: item.variant?.img ?? item.product?.img ?? null,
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
}
