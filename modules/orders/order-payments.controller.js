import { OrderModel } from "./orders.service.js";
import { stateOf } from "./lib/order-view.js";

export class OrderPaymentsController {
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

  static async confirmTransfer(req, res, next) {
    try {
      const { id: orderId } = req.params;

      const order = await OrderModel.confirmTransfer({
        tenantId: req.tenantId,
        orderId,
        confirmedById: req.user.id,
        amount: req.body.amount,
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
      });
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
