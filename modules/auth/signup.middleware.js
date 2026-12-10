import { DEFAULTS } from "../../config.js";
import { createError } from "../../shared/utils/error.js";
import { isSmtpConfigured } from "../../shared/infra/mailer.js";

/**
 * Las tiendas se dan de alta a mano (`prisma/create-tenant.js`): los clientes se
 * consiguen puerta a puerta. En producción el registro por formulario se abre solo
 * con `ALLOW_SIGNUP=true`, una decisión explícita, y además con SMTP: sin SMTP el
 * alta auto-verifica el email (`UserModel.register`), y abrirla así es que cualquiera
 * cree una tienda con panel propio en un request. Antes alcanzaba con configurar el
 * SMTP, así que prenderlo para mandar otros mails abría el registro sin querer.
 *
 * Cubre también el registro de clientes de la tienda: producción no usa cuentas de
 * cliente (se compra como invitado).
 *
 * Fuera de producción queda abierta: es como se crean tiendas en local y en los tests.
 */
export function requireOpenSignup(_req, _res, next) {
  if (DEFAULTS.NODE_ENV !== "production") return next();
  if (DEFAULTS.ALLOW_SIGNUP && isSmtpConfigured()) return next();

  next(
    createError(
      "El registro no está abierto",
      "SIGNUP_CLOSED",
      404
    )
  );
}
