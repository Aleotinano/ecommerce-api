/**
 * Corregir el teléfono de un pedido desde la tienda, con el link de seguimiento o con
 * la sesión de la cuenta. Solo mientras está en `NEW`: después el negocio ya pudo
 * haber escrito al número anterior, y el cambio lo hace el panel (ver `review.js`).
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { resolveContactPhone } from "../lib/guards.js";
import { getByTrackingToken, getUserOrderById } from "./reads.js";

export async function updateContactPhone({
  tenantId,
  token,
  orderId,
  userId,
  contactPhone,
}) {
  const read = () =>
    token
      ? getByTrackingToken({ tenantId, token })
      : getUserOrderById({ tenantId, userId, orderId });

  const order = await read();
  const config = await prisma.tenantConfig.findUnique({
    where: { tenantId },
    select: { customerPhoneCountry: true, customerPhoneArea: true },
  });
  const { phone } = resolveContactPhone({ typed: contactPhone, config, require: true });

  await prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({
      where: { id: order.id, tenantId, status: "NEW" },
      data: { contactPhone: phone },
    });
    if (count === 0) {
      throw createError(
        "El negocio ya tomó tu pedido. Escribile para cambiar el teléfono.",
        "ORDER_NOT_NEW",
        409
      );
    }

    // Si el número mal escrito también quedó en la cuenta, se corrige ahí. Con el link
    // solo no: alcanza para el pedido, no para la cuenta.
    if (!token && order.contactPhone) {
      await tx.user.updateMany({
        where: { id: userId, tenantId, phone: order.contactPhone },
        data: { phone },
      });
    }
  });

  return read();
}
