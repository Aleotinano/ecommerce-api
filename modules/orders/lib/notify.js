/**
 * Avisos al cliente por cambio de estado. Todo best-effort y SIEMPRE fuera de la
 * transacción: la orden ya quedó confirmada en DB, así que un problema mandando el
 * mail no puede tumbar la operación.
 */
import prisma from "../../../shared/infra/prisma.js";
import { sendMail, buildOrderStatusEmail } from "../../../shared/infra/mailer.js";
import { logger } from "../../../shared/infra/logger.js";
import { TENANT_NAME_SELECT, tenantDisplayName } from "../../tenants/lib/tenant-name.js";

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

/**
 * Notifica un avance AUTOMÁTICO (ver `applyAutoAdvance`). Las acciones que lo
 * disparan —revisión, confirmación de cobro— no cargan al usuario ni al tenant,
 * así que se traen acá y solo cuando la orden efectivamente avanzó: para el
 * cliente es el mismo mail de siempre, no importa quién movió el estado.
 */
export async function notifyAutoAdvance(orderId, status) {
  const info = await prisma.order.findFirst({
    where: { id: orderId },
    select: {
      user: { select: { email: true } },
      tenant: { select: TENANT_NAME_SELECT },
    },
  });

  await sendStatusEmail({
    orderId,
    status,
    email: info?.user?.email,
    tenantName: tenantDisplayName(info?.tenant),
  });
}
