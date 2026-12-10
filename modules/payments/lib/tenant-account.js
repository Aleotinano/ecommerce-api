import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { decryptSecret } from "../../../shared/infra/crypto.js";

/** Token descifrado e id de la cuenta de MP del tenant, o un 409 si no conectó. */
export async function getTenantMercadoPagoAccount(tenantId) {
  const config = await prisma.tenantConfig.findUnique({
    where: { tenantId },
    select: { mercadoPagoAccessToken: true, mercadoPagoUserId: true },
  });

  if (!config?.mercadoPagoAccessToken || !config.mercadoPagoUserId) {
    throw createError(
      "Este negocio no tiene una cuenta de Mercado Pago conectada",
      "MERCADOPAGO_ACCOUNT_NOT_CONNECTED",
      409
    );
  }

  try {
    return {
      accessToken: decryptSecret(config.mercadoPagoAccessToken),
      userId: config.mercadoPagoUserId,
    };
  } catch {
    // Mismo caso que CLOUDINARY_CREDENTIALS_UNREADABLE: el token se cifró con otra
    // SECRET_ENC_KEY. No se arregla reintentando; hay que volver a cargarlo.
    throw createError(
      "No se pudo leer el token de Mercado Pago guardado: volvé a cargarlo",
      "MERCADOPAGO_CREDENTIALS_UNREADABLE",
      500
    );
  }
}
