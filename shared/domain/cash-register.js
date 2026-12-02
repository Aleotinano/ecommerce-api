import { DEFAULTS } from "../../config.js";

// La caja cuenta si el tenant la tiene prendida Y el módulo no está congelado
// (`CASH_DELIVERY_MODULES`). Congelada, nadie puede abrir un turno (sus rutas dan
// 404): sin esto, en un tenant con la caja prendida cada cobro chocaba con
// CASH_SESSION_NOT_OPEN. El flag del tenant no se toca: al descongelar vuelve solo.
export function isCashRegisterOn(config) {
  return Boolean(DEFAULTS.CASH_DELIVERY_MODULES && config?.cashRegisterEnabled);
}
