import { DEFAULTS } from "../../config.js";
import { createError } from "../../shared/utils/error.js";
import { isSmtpConfigured } from "../../shared/infra/mailer.js";

/**
 * Las tiendas se dan de alta a mano (`prisma/create-tenant.js`): los clientes se
 * consiguen puerta a puerta. Sin SMTP el alta por formulario auto-verifica el email
 * (`UserModel.register`), así que dejarla abierta en producción es que cualquiera
 * cree una tienda con panel propio en un request. Se abre sola el día que haya SMTP,
 * porque ahí la verificación por mail vuelve a ser real.
 *
 * Cubre también el registro de clientes de la tienda: producción no usa cuentas de
 * cliente (se compra como invitado) y sin SMTP también se auto-verifican.
 *
 * Fuera de producción queda abierta: es como se crean tiendas en local y en los tests.
 */
export function requireOpenSignup(_req, _res, next) {
  if (DEFAULTS.NODE_ENV !== "production" || isSmtpConfigured()) return next();

  next(
    createError(
      "El registro no está abierto",
      "SIGNUP_CLOSED",
      404
    )
  );
}
