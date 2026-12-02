/**
 * Invariantes que dependen del TENANT, no del sistema: qué métodos acepta esta
 * tienda y con qué teléfono se guarda una orden. No pueden vivir en Zod —Zod no
 * conoce el tenant—, así que viven acá y los comparten el checkout (`create`) y la
 * revisión admin (`reviewOrder`), que son las dos puertas por las que se elige
 * método de pago/entrega.
 */
import { createError } from "../../../shared/utils/error.js";
import { normalizeCustomerPhone } from "../../../shared/utils/phone.js";

/**
 * Valida que el método pedido esté HABILITADO para el tenant.
 *
 * Los enums de `modules/orders/orders.schema.js` son los valores posibles del sistema;
 * estas listas son los que este tenant acepta (`TenantConfig`, seteado desde un
 * perfil — ver `modules/tenants/lib/tenant-profiles.js`). La validación no puede vivir en Zod
 * porque Zod no conoce el tenant, así que vive acá, al lado del otro invariante de
 * pago (`PAYMENT_AMOUNTS_MISMATCH`).
 *
 * Una lista vacía o ausente se trata como "todo habilitado": es lo que había antes
 * de que estas columnas existieran, y evita que una config a medio migrar deje al
 * tenant sin poder vender.
 *
 * @param {string[]|null|undefined} enabled
 * @param {string} requested
 * @param {"PAYMENT"|"FULFILLMENT"} kind
 */
export function assertMethodEnabled(enabled, requested, kind) {
  if (!Array.isArray(enabled) || enabled.length === 0) return;
  if (enabled.includes(requested)) return;

  const config = {
    PAYMENT: {
      code: "PAYMENT_METHOD_NOT_ENABLED",
      message: "El método de pago no está habilitado para esta tienda",
    },
    FULFILLMENT: {
      code: "FULFILLMENT_METHOD_NOT_ENABLED",
      message: "La forma de entrega no está habilitada para esta tienda",
    },
  }[kind];

  const error = createError(config.message, config.code, 400);
  // El panel (y el storefront) necesitan poder decir qué SÍ se puede, no solo que
  // esto no.
  error.details = { pedido: requested, habilitados: enabled };
  throw error;
}

/**
 * Resuelve con qué teléfono se guarda una orden.
 *
 * Precedencia: lo que se tipeó en este checkout gana sobre lo que el cliente
 * tenga guardado, porque alguien puede estar encargando para la casa de la madre
 * y querer que llamen a otro número. El de la cuenta es el fallback.
 *
 * @returns {{ phone: string|null, saveToUser: boolean }} `saveToUser` marca que
 *   el cliente no tenía teléfono y este hay que dejárselo guardado, para que la
 *   próxima vez el checkout venga prellenado.
 */
export function resolveContactPhone({ typed, stored, config, enforce, require: alwaysRequire }) {
  const policy = {
    country: config?.customerPhoneCountry ?? "54",
    area: config?.customerPhoneArea ?? null,
  };

  // `enforce` es falso para las órdenes que carga un admin a mano: quien las
  // carga tiene al cliente al teléfono en ese mismo momento, y el panel todavía
  // no tiene el campo. Bloquearlas sería frenar el trabajo por un dato que esa
  // pantalla no puede dar. El número se completa después, en la revisión.
  //
  // `require` pisa la política del tenant y es para el checkout de invitado: sin
  // cuenta, el teléfono es el ÚNICO dato de contacto que queda. Un tenant con
  // `customerPhoneMode: "off"` puede permitírselo porque tiene el mail y el
  // historial de la cuenta; con un invitado, un pedido sin teléfono es un pedido
  // que nadie puede confirmar.
  const mode = alwaysRequire
    ? "required"
    : enforce
      ? (config?.customerPhoneMode ?? "required")
      : "optional";

  if (mode === "off") return { phone: null, saveToUser: false };

  const typedRaw = typeof typed === "string" ? typed.trim() : "";

  if (typedRaw) {
    const normalized = normalizeCustomerPhone(typedRaw, policy);
    if (!normalized) {
      // Se avisa en vez de guardar algo inservible: un número mal cargado es
      // indistinguible de no tener número cuando hay que llamar.
      throw createError(
        "El teléfono no parece válido. Revisá que tenga característica y número.",
        "INVALID_CONTACT_PHONE",
        400
      );
    }
    return { phone: normalized, saveToUser: !stored };
  }

  if (stored) return { phone: stored, saveToUser: false };

  if (mode === "required") {
    throw createError(
      "Hace falta un teléfono de contacto para confirmar el pedido",
      "CONTACT_PHONE_REQUIRED",
      400
    );
  }

  return { phone: null, saveToUser: false };
}
