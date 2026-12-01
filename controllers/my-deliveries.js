import { OrderModel } from "../services/orders/index.js";
import { courierActor } from "../services/orders/use-cases/delivery.js";
import {
  collectionOf,
  deliveryStateOf,
} from "../services/orders/delivery-state.js";
import { paymentSummary } from "../services/orders/state.js";
import { mapsLinkFor } from "../shared/whatsapp-link.js";

// Lo que el repartidor necesita de un pedido para llevarlo y cobrarlo, y nada
// más: sin el libro de cobros ni los blockers del panel, y sin quién del local
// hizo qué. `collect` es la cuenta de la rendición, así lo que la pantalla le dice
// que cobre es lo que después se le pide que traiga; `cash` es con cuánto abona
// el cliente y el vuelto que tiene que llevar.
function courierOrderView(order) {
  return {
    id: order.id,
    deliveryState: deliveryStateOf(order),
    deliveryRun: order.deliveryRun
      ? { id: order.deliveryRun.id, departedAt: order.deliveryRun.departedAt }
      : null,
    runPosition: order.runPosition,
    contactName: order.contactName,
    contactPhone: order.contactPhone,
    addressText: order.addressText,
    addressDetails: order.addressDetails,
    addressLat: order.addressLat,
    addressLng: order.addressLng,
    mapsUrl: mapsLinkFor(order),
    total: order.total,
    paymentMethod: order.paymentMethod,
    collect: collectionOf(order),
    cash: paymentSummary(order).cash,
    collectedVia: order.collectedVia,
    attemptFailedAt: order.attemptFailedAt,
    attemptFailedReason: order.attemptFailedReason,
    retryQueuedAt: order.retryQueuedAt,
    deliveredAt: order.deliveredAt,
  };
}

const actorOf = (req) => courierActor({ courierId: req.courier.id, userId: req.user.id });

async function respond(req, res, next, message, action) {
  try {
    const order = await action();
    return res.json({ message, order: courierOrderView(order) });
  } catch (error) {
    next(error);
  }
}

export class MyDeliveriesController {
  static async list(req, res, next) {
    try {
      const { onTheWay, upcoming, delivered } = await OrderModel.getCourierDeliveries({
        tenantId: req.tenantId,
        courierId: req.courier.id,
      });

      return res.json({
        courier: req.courier,
        onTheWay: onTheWay.map(courierOrderView),
        upcoming: upcoming
          ? {
              run: { id: upcoming.run.id, createdAt: upcoming.run.createdAt },
              orders: upcoming.orders.map(courierOrderView),
            }
          : null,
        delivered: {
          orders: delivered.orders.map(courierOrderView),
          total: delivered.total,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  static async depart(req, res, next) {
    try {
      const run = await OrderModel.departRun({
        tenantId: req.tenantId,
        runId: req.params.id,
        actor: actorOf(req),
      });

      return res.json({
        message: "Salió la vuelta",
        run: { id: run.id, departedAt: run.departedAt },
      });
    } catch (error) {
      next(error);
    }
  }

  static async markDelivered(req, res, next) {
    await respond(req, res, next, "Entrega registrada", () =>
      OrderModel.markDelivered({
        tenantId: req.tenantId,
        orderId: req.params.id,
        channel: req.body?.channel,
        actor: actorOf(req),
      }),
    );
  }

  static async undoDelivery(req, res, next) {
    await respond(req, res, next, "La entrega se deshizo", () =>
      OrderModel.undoDelivery({
        tenantId: req.tenantId,
        orderId: req.params.id,
        actor: actorOf(req),
      }),
    );
  }

  static async markFailed(req, res, next) {
    await respond(req, res, next, "Quedó marcado que no estaba", () =>
      OrderModel.markFailed({
        tenantId: req.tenantId,
        orderId: req.params.id,
        reason: req.body?.reason ?? null,
        actor: actorOf(req),
      }),
    );
  }

  static async retry(req, res, next) {
    await respond(req, res, next, "Va al final de la vuelta", () =>
      OrderModel.queueRetry({
        tenantId: req.tenantId,
        orderId: req.params.id,
        actor: actorOf(req),
      }),
    );
  }

  static async postpone(req, res, next) {
    await respond(req, res, next, "Queda para la próxima salida", () =>
      OrderModel.postponeDelivery({
        tenantId: req.tenantId,
        orderId: req.params.id,
        actor: actorOf(req),
      }),
    );
  }
}
