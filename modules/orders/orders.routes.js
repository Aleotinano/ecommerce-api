import { Router } from "express";
import { OrderController } from "./orders.controller.js";
import { OrderDeliveryController } from "./order-delivery.controller.js";
import { OrderPaymentsController } from "./order-payments.controller.js";
import { verifyToken } from "../auth/auth.middleware.js";
import { requirePermission } from "../auth/permission.middleware.js";
import { requireCashDeliveryModules } from "../../shared/middleware/betaModules.js";
import { PERMISSIONS } from "../auth/lib/permissions.js";
import { validate } from "../../shared/middleware/validate.js";
import {
  orderStatus,
  orderEstimatedReady,
  orderQuery,
  orderReview,
  orderDispatch,
  orderDeliveryFailed,
  orderDelivered,
  orderLocation,
  orderConfirmDeposit,
  orderConfirmTransfer,
  orderConfirmPayment,
  orderPaymentCreate,
  orderReceiptCreate,
  orderReceiptParams,
  orderCreate,
  orderExportQuery,
} from "./orders.schema.js";
import { validateId } from "../../shared/schemas/id.schema.js";
import { uploadReceipt, normalizeMultipartBody } from "../../shared/middleware/upload.js";
import { createError } from "../../shared/utils/error.js";

export const ordersRouter = Router();

const orders = requirePermission(PERMISSIONS.ORDENES);
// Asignar, lo que pasa en la puerta y la ubicación son del reparto, aunque vivan
// bajo `/orders`: un Cajero ve las órdenes pero no arma el despacho.
const dispatch = requirePermission(PERMISSIONS.DESPACHO);

const validation = {
  id: validate({ params: validateId }),
  create: validate({ body: orderCreate }),
  update: validate({ body: orderStatus }),
  estimatedReady: validate({ body: orderEstimatedReady }),
  review: validate({ body: orderReview }),
  dispatch: validate({ body: orderDispatch }),
  deliveryFailed: validate({ body: orderDeliveryFailed }),
  delivered: validate({ body: orderDelivered }),
  location: validate({ body: orderLocation }),
  confirmDeposit: validate({ body: orderConfirmDeposit }),
  confirmTransfer: validate({ body: orderConfirmTransfer }),
  confirmPayment: validate({ body: orderConfirmPayment }),
  payment: validate({ body: orderPaymentCreate }),
  receipt: validate({ body: orderReceiptCreate }),
  receiptParams: validate({ params: orderReceiptParams }),
  query: validate({ query: orderQuery }),
  exportQuery: validate({ query: orderExportQuery }),
};

// Espejo de `rejectExplicitItems` (modules/orders/store-orders.routes.js): allá el pedido sale
// del carrito y acá no hay ninguno que convertir — el carrito del operador es el
// suyo, no el del cliente que tiene enfrente.
function requireExplicitItems(req, _res, next) {
  if (!Array.isArray(req.body?.items) || req.body.items.length === 0) {
    return next(
      createError(
        "La venta de mostrador tiene que traer sus líneas en items",
        "ITEMS_REQUIRED",
        400
      )
    );
  }
  next();
}

// Subida de comprobante: multer + verificación del contenido real del archivo, y
// después el casteo de los campos de texto del multipart (llegan todos como
// string) para que Zod vea números y arrays, no `"5"` y `"[1,2]"`.
const receiptUpload = [uploadReceipt, normalizeMultipartBody];

// La venta de mostrador, y nada más. Sin el permiso cualquier cuenta con
// token podía crear una orden `origin: ADMIN`, que es la que saltea el guard de
// revisión, el modo carta y las coordenadas obligatorias de envío. El cliente
// compra por `/store/orders`, que no pide cuenta.
//
// `requireExplicitItems` antes de `validate` por lo mismo que en la ruta de
// tienda: "acá van items" es mejor diagnóstico que un error de forma de Zod.
ordersRouter.post(
  "/",
  verifyToken,
  orders,
  requireExplicitItems,
  validation.create,
  OrderController.create
);

// Obtener todas órdenes de usuario
ordersRouter.get("/", verifyToken, orders, validation.query, OrderController.getAll);

// Obtener todas las órdenes
ordersRouter.get(
  "/all",
  verifyToken,
  orders,
  validation.query,
  OrderController.getUserOrders
);

// Cuántas órdenes hay por estado (encabezados del tablero del admin).
// Va ANTES de "/:id": si no, la toma la ruta de detalle y muere en validateId.
ordersRouter.get(
  "/counts",
  verifyToken,
  orders,
  validation.query,
  OrderController.getStatusCounts
);

// Las órdenes del rango en una planilla ("el Excel de hoy"). Como `/counts`, va
// ANTES de "/:id": si no, la toma la ruta de detalle y muere en validateId.
ordersRouter.get(
  "/export",
  verifyToken,
  orders,
  validation.exportQuery,
  OrderController.exportOrders
);

// Obtener una orden específica del usuario
ordersRouter.get("/:id", verifyToken, orders, validation.id, OrderController.getById);

// Actualizar el status de una orden
ordersRouter.patch(
  "/:id",
  verifyToken,
  orders,
  validation.id,
  validation.update,
  OrderController.update
);

// Corregir para cuándo va a estar listo. Ruta propia porque no es un cambio de estado.
ordersRouter.patch(
  "/:id/estimated-ready",
  verifyToken,
  orders,
  validation.id,
  validation.estimatedReady,
  OrderController.updateEstimatedReady
);

// Revisar/validar un pedido (procedencia BOT) — corrección inline opcional
ordersRouter.post(
  "/:id/review",
  verifyToken,
  orders,
  validation.id,
  validation.review,
  OrderController.review
);

// Despachar: asignarle un repartidor a una orden DELIVERY lista. No es un
// cambio de estado (ver Order.courierId en prisma/schema.prisma), por eso es
// una ruta propia y no un valor más de `orderStatus`.
ordersRouter.post(
  "/:id/dispatch",
  verifyToken,
  requireCashDeliveryModules,
  dispatch,
  validation.id,
  validation.dispatch,
  OrderDeliveryController.dispatch
);

// Lo que pasa en la puerta. Ninguna mueve `OrderStatus`: el estado de reparto se
// deriva (modules/orders/lib/delivery-state.js). Entregar NO completa la orden: la
// plata sigue en la calle hasta la rendición del repartidor.
ordersRouter.post(
  "/:id/delivery/failed",
  verifyToken,
  requireCashDeliveryModules,
  dispatch,
  validation.id,
  validation.deliveryFailed,
  OrderDeliveryController.markFailed
);

ordersRouter.post(
  "/:id/delivery/retry",
  verifyToken,
  requireCashDeliveryModules,
  dispatch,
  validation.id,
  OrderDeliveryController.retry
);

ordersRouter.post(
  "/:id/delivery/postpone",
  verifyToken,
  requireCashDeliveryModules,
  dispatch,
  validation.id,
  OrderDeliveryController.postpone
);

ordersRouter.post(
  "/:id/delivery/delivered",
  verifyToken,
  requireCashDeliveryModules,
  dispatch,
  validation.id,
  validation.delivered,
  OrderDeliveryController.markDelivered
);

// «Deshacer» la entrega: solo mientras no se rindió.
ordersRouter.delete(
  "/:id/delivery/delivered",
  verifyToken,
  requireCashDeliveryModules,
  dispatch,
  validation.id,
  OrderDeliveryController.undoDelivery
);

ordersRouter.patch(
  "/:id/location",
  verifyToken,
  requireCashDeliveryModules,
  dispatch,
  validation.id,
  validation.location,
  OrderDeliveryController.updateLocation
);

// Confirmar la seña de un pedido (el dueño verificó la transferencia)
ordersRouter.post(
  "/:id/confirm-deposit",
  verifyToken,
  orders,
  validation.id,
  validation.confirmDeposit,
  OrderPaymentsController.confirmDeposit
);

// Confirmar que la transferencia del pago llegó (revisión manual, no automática).
// Acepta el comprobante en el mismo request (multipart, campo `receipt`) para que
// quien ya decidió confirme y adjunte de una; con JSON puro funciona igual que
// siempre.
ordersRouter.post(
  "/:id/confirm-transfer",
  verifyToken,
  orders,
  receiptUpload,
  validation.id,
  validation.confirmTransfer,
  OrderPaymentsController.confirmTransfer
);

// Comprobantes de la transferencia: el archivo que se miró para dar el cobro por
// bueno. Adjuntar NO confirma nada — son dos actos distintos a propósito, ver
// modules/orders/order-receipts.service.js.
ordersRouter.post(
  "/:id/receipts",
  verifyToken,
  orders,
  receiptUpload,
  validation.id,
  validation.receipt,
  OrderPaymentsController.addReceipt
);

ordersRouter.get(
  "/:id/receipts",
  verifyToken,
  orders,
  validation.id,
  OrderPaymentsController.getReceipts
);

// Borrar es solo de ADMIN: no es una corrección cosmética, saca del proveedor un
// archivo que quizá alguien ya usó para confirmar un cobro.
ordersRouter.delete(
  "/:id/receipts/:receiptId",
  verifyToken,
  requirePermission(PERMISSIONS.COMPROBANTES_BORRAR),
  validation.receiptParams,
  OrderPaymentsController.removeReceipt
);

// Dar por cobrado el total de la orden → paymentStatus = PAID_IN_FULL
ordersRouter.post(
  "/:id/confirm-payment",
  verifyToken,
  orders,
  validation.id,
  validation.confirmPayment,
  OrderPaymentsController.confirmPayment
);

// Libro de cobros de la orden: una fila por cobro, con vía y monto. Los tres
// confirm-* de arriba son atajos que escriben en este mismo libro.
ordersRouter.post(
  "/:id/payments",
  verifyToken,
  orders,
  validation.id,
  validation.payment,
  OrderPaymentsController.registerPayment
);

ordersRouter.get(
  "/:id/payments",
  verifyToken,
  orders,
  validation.id,
  OrderPaymentsController.getPayments
);
