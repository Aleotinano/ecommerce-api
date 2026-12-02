/**
 * Fachada del dominio de órdenes: `OrderModel`.
 *
 * Acá no hay lógica, solo la composición: la lista de abajo es la API completa del
 * dominio de un vistazo. Cada método vive en su archivo, y el mapa del directorio es
 * este:
 *
 * - `state.js`     — motor puro: transiciones, blockers, resumen de dinero, avance
 *                    automático. Sin DB propia, lo importa también el controller.
 * - `statuses.js`  — catálogo de estados (el único lugar donde un estado tiene nombre).
 * - `archive.js`   — archivado de las terminales; lo dispara el cierre de turno de Caja.
 * - `delivery-state.js` — estado de reparto derivado y qué acción vale en cada uno. Puro.
 * - `receipts.js`  — `OrderReceiptModel`: los comprobantes de transferencia.
 * - `export.js`    — la planilla xlsx.
 * - `internal/`    — helpers privados del dominio: el `where`/`include` compartidos,
 *                    el pricing server-side, el descuento de stock, los guards de
 *                    tenant, el libro de cobros y los avisos por mail.
 * - `use-cases/`   — un archivo por grupo de métodos de este objeto.
 *
 * Lo que exporta este index es SOLO `OrderModel`; `state.js`, `statuses.js` y
 * `receipts.js` se importan directo desde su archivo, como siempre.
 */
import { create } from "./use-cases/create.js";
import { createDraft } from "./use-cases/create-draft.js";
import {
  exportOrders,
  getAll,
  getByTrackingToken,
  getOrderById,
  getOrdersForExport,
  getStatusCounts,
  getUserOrderById,
  getUserOrders,
} from "./use-cases/reads.js";
import { updateOrderStatus } from "./use-cases/update-status.js";
import { reviewOrder } from "./use-cases/review.js";
import {
  confirmDeposit,
  confirmPayment,
  confirmTransfer,
  getPayments,
  registerPayment,
} from "./use-cases/payments.js";
import { previewCartTotal } from "./use-cases/preview.js";
import { dispatchOrder } from "./use-cases/dispatch.js";
import {
  departRun,
  markDelivered,
  markFailed,
  postponeDelivery,
  queueRetry,
  undoDelivery,
  updateLocation,
} from "./use-cases/delivery.js";
import { previewSettlement, settleCourier } from "./use-cases/settlement.js";
import { getCourierDeliveries } from "./use-cases/courier-deliveries.js";

export const OrderModel = {
  // Creación
  create,
  createDraft,

  // Lectura
  getAll,
  getUserOrderById,
  getByTrackingToken,
  getOrderById,
  getUserOrders,
  getOrdersForExport,
  exportOrders,
  getStatusCounts,
  previewCartTotal,

  // Ciclo de vida
  updateOrderStatus,
  reviewOrder,
  dispatchOrder,

  // Reparto
  departRun,
  markFailed,
  queueRetry,
  postponeDelivery,
  markDelivered,
  undoDelivery,
  updateLocation,
  previewSettlement,
  settleCourier,
  getCourierDeliveries,

  // Cobros
  confirmDeposit,
  confirmTransfer,
  confirmPayment,
  registerPayment,
  getPayments,
};
