import { OrderModel } from "./orders.service.js";
import { staffActor } from "./use-cases/delivery.js";
import {
  buildCourierWhatsappBlock,
  deliveryOf,
  fulfillmentOf,
  stateOf,
} from "./lib/order-view.js";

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

export class OrderDeliveryController {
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
}
