/**
 * Fachada del dominio de órdenes: `OrderModel`.
 *
 * Acá no hay lógica, solo la composición: la lista de abajo es la API completa del
 * dominio de un vistazo. Cada método vive en su archivo, y el mapa del directorio es
 * este:
 *
 * - `use-cases/`   — un archivo por grupo de métodos de este objeto.
 * - `order-receipts.service.js` — `OrderReceiptModel`: los comprobantes de transferencia.
 * - `lib/state.js`    — motor puro: transiciones, blockers, resumen de dinero, avance
 *                       automático. Sin DB propia, lo importan también otros módulos.
 * - `lib/statuses.js` — catálogo de estados (el único lugar donde un estado tiene nombre).
 * - `lib/archive.js`  — archivado de las terminales; lo dispara el cierre de turno de Caja.
 * - `lib/delivery-state.js` — estado de reparto derivado y qué acción vale en cada uno. Puro.
 * - `lib/export.js`   — la planilla xlsx.
 * - el resto de `lib/` — el `where`/`include` compartidos, el pricing server-side, el
 *                       descuento de stock, los guards de tenant, el libro de cobros y
 *                       los avisos por mail.
 *
 * Este archivo exporta SOLO `OrderModel`; lo de `lib/` se importa directo desde su
 * archivo.
 */
import { create } from "./use-cases/create.js";
import { createDraft, previewDraft } from "./use-cases/create-draft.js";
import {
  exportOrders,
  getAll,
  getByTrackingToken,
  getOrderById,
  getOrdersForExport,
  getStatusCounts,
  getUserOrderById,
  getUserOrders,
  getWorkDays,
} from "./use-cases/reads.js";
import { updateOrderStatus } from "./use-cases/update-status.js";
import { updateEstimatedReady } from "./use-cases/estimated-ready.js";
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
  previewDraft,

  // Lectura
  getAll,
  getUserOrderById,
  getByTrackingToken,
  getOrderById,
  getUserOrders,
  getOrdersForExport,
  exportOrders,
  getStatusCounts,
  getWorkDays,
  previewCartTotal,

  // Ciclo de vida
  updateOrderStatus,
  updateEstimatedReady,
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
