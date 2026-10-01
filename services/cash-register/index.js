/**
 * Fachada del dominio de caja: `CashRegisterModel`. Caja registradora — el turno
 * de caja física del local, opt-in por tenant (`TenantConfig.cashRegisterEnabled`).
 * Es un turno explícito (apertura → cierre), no un día calendario. Ver [[Caja]].
 *
 * Acá no hay lógica, solo composición. Mapa del directorio:
 *
 * - `math.js`           — aritmética pura del arqueo (signo, netos). Sin DB.
 * - `shifts.js`         — los tres turnos del día y su horario, puro. Solo rotula.
 * - `export.js`         — la planilla xlsx.
 * - `order-payments.js` — el enganche con el libro de cobros de una orden.
 * - `settlement-difference.js` — el turno y la diferencia de la rendición de un cadete.
 * - `internal/`         — constantes compartidas, helpers de turno/etiquetas/nombres.
 * - `use-cases/`        — un archivo por grupo de métodos de este objeto.
 *
 * Lo que exporta este index es `CashRegisterModel` y las dos constantes que algo
 * externo necesita crudas; `math.js` y `order-payments.js` se importan directo
 * desde su archivo, como siempre.
 */
import { DEFAULT_CASH_CATEGORIES, SYSTEM_CASH_CATEGORIES } from "./internal/categories.js";
import {
  close,
  getAll,
  getById,
  getCurrent,
  getShiftSuggestion,
  open,
} from "./use-cases/session.js";
import { addMovement, getSummary } from "./use-cases/movements.js";
import {
  createCategory,
  deleteCategory,
  ensureDefaultCategories,
  listCategories,
  updateCategory,
} from "./use-cases/categories.js";
import { exportPeriod, exportSession } from "./use-cases/exports.js";

export { DEFAULT_CASH_CATEGORIES, SYSTEM_CASH_CATEGORIES };

export const CashRegisterModel = {
  // Turno
  getCurrent,
  getShiftSuggestion,
  open,
  close,
  getAll,
  getById,
  exportSession,
  exportPeriod,

  // Movimientos
  addMovement,
  getSummary,

  // Etiquetas
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  ensureDefaultCategories,
};
