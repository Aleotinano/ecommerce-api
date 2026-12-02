import { DEFAULTS } from "../../../config.js";

/**
 * Qué puede hacer cada rol. Es la ÚNICA copia: los routers piden un permiso con
 * `requirePermission` (modules/auth/permission.middleware.js), `/auth/me` le manda al panel la
 * lista del usuario logueado, y el panel arma su menú y protege sus páginas con esa
 * misma lista. Antes cada router tenía su `["ADMIN", "STAFF"]` a mano, y sumar un
 * rol era tocar quince archivos y olvidarse de uno.
 *
 * Los roles son fijos y sus permisos también: el admin elige el rol de cada
 * persona, no arma roles. Un permiso es una CAPACIDAD, no una página — «despacho»
 * cubre la pantalla de Despacho y los endpoints que usa, estén en `/orders` o en
 * `/couriers`.
 */

export const PERMISSIONS = Object.freeze({
  CATALOGO: "catalogo",
  ORDENES: "ordenes",
  DESPACHO: "despacho",
  REPARTIDORES: "repartidores",
  CAJA: "caja",
  CAJA_CONFIGURAR: "caja:configurar",
  ESTADISTICAS: "estadisticas",
  SUGERENCIAS: "sugerencias",
  CONFIGURACION: "configuracion",
  EQUIPO: "equipo",
  // Borrar un comprobante saca del proveedor un archivo que quizá alguien ya usó
  // para confirmar un cobro: no es una corrección cosmética.
  COMPROBANTES_BORRAR: "comprobantes:borrar",
  MIS_ENVIOS: "mis-envios",
});

const P = PERMISSIONS;

/**
 * El Encargado (`STAFF`) conserva exactamente lo que tenía cuando las listas eran
 * `["ADMIN", "STAFF"]`. El repartidor no ve el panel de gestión: solo sus envíos.
 */
export const ROLE_PERMISSIONS = Object.freeze({
  ADMIN: Object.values(P).filter((permission) => permission !== P.MIS_ENVIOS),
  STAFF: [
    P.CATALOGO,
    P.ORDENES,
    P.DESPACHO,
    P.REPARTIDORES,
    P.CAJA,
    P.ESTADISTICAS,
    P.SUGERENCIAS,
  ],
  CASHIER: [P.ORDENES, P.CAJA],
  COURIER: [P.MIS_ENVIOS],
  CUSTOMER: [],
});

/** Los roles que entran al panel. El cliente del storefront no es uno. */
export const PANEL_ROLES = Object.freeze(["ADMIN", "STAFF", "CASHIER", "COURIER"]);

/**
 * Los que se dan desde «Equipo». El repartidor no: su cuenta cuelga de su ficha en
 * «Repartidores», porque sin esa ficha no tendría vueltas ni pedidos que ver.
 */
export const STAFF_ROLES = Object.freeze(["ADMIN", "STAFF", "CASHIER"]);

// Caja y despacho congelados (`CASH_DELIVERY_MODULES` apagado): sus permisos no se
// otorgan, así el panel no muestra esos menús y `can()` tampoco los da por buenos.
const FROZEN_PERMISSIONS = new Set([
  P.CAJA,
  P.CAJA_CONFIGURAR,
  P.DESPACHO,
  P.REPARTIDORES,
  P.MIS_ENVIOS,
]);

export function permissionsOf(role) {
  const permissions = ROLE_PERMISSIONS[role] ?? [];
  if (DEFAULTS.CASH_DELIVERY_MODULES) return permissions;
  return permissions.filter((permission) => !FROZEN_PERMISSIONS.has(permission));
}

export function can(role, permission) {
  return permissionsOf(role).includes(permission);
}
