/**
 * Avisos al cliente por cambio de estado. Todo best-effort y SIEMPRE fuera de la
 * transacción: la orden ya quedó confirmada en DB, así que un problema mandando el
 * mail no puede tumbar la operación.
 */
import { sendMail, buildOrderStatusEmail } from "../../../shared/infra/mailer.js";
import { logger } from "../../../shared/infra/logger.js";

const log = logger.child({ module: "orders" });

/**
 * Aviso al cliente de que su pedido cambió de estado. Best-effort: la orden ya
 * quedó confirmada en DB, así que un problema mandando el mail no puede tumbar
 * la operación. Se llama SIEMPRE fuera de la transacción.
 */
export async function sendStatusEmail({ orderId, status, email, tenantName }) {
  if (!email) return;

  try {
    const { subject, text, html } = buildOrderStatusEmail({
      orderId,
      status,
      tenantName,
    });
    await sendMail({ to: email, subject, text, html });
  } catch (error) {
    log.error(
      { err: error, orderId, status },
      "no se pudo enviar el email de cambio de estado"
    );
  }
}
