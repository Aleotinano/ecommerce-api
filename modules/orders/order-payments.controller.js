import { OrderModel } from "./orders.service.js";
import { OrderReceiptModel } from "./order-receipts.service.js";
import {
  cleanupUploadedReceipt,
  getUploadedReceiptFile,
} from "../../shared/middleware/upload.js";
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

  /** Adjunta un comprobante SIN confirmar nada (ver modules/orders/order-receipts.service.js). */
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
