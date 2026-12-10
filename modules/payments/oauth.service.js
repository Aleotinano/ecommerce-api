import jwt from "jsonwebtoken";
import prisma from "../../shared/infra/prisma.js";
import { DEFAULTS } from "../../config.js";
import { createError } from "../../shared/utils/error.js";
import { assertEncryptionKey, decryptSecret, encryptSecret } from "../../shared/infra/crypto.js";
import { logger } from "../../shared/infra/logger.js";
import {
  authorizationUrl,
  exchangeCode,
  isOAuthConfigured,
  refreshToken,
} from "../../shared/infra/mercadopago-oauth.js";
import { invalidateTenantConfigCache } from "../tenants/tenant-config.service.js";

const log = logger.child({ module: "mercadopago:oauth" });

const STATE_PURPOSE = "mercadopago-oauth";
const STATE_TTL = "10m";
// MP da 180 días. Renovar con un mes de margen deja tiempo a que un cron que se
// cayó unos días, o MP sin responder, no terminen en una cuenta desconectada.
const RENEW_WITHIN_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function assertReady() {
  if (!isOAuthConfigured()) {
    throw createError(
      "Conectar Mercado Pago no está disponible en este servidor. Podés pegar el Access Token a mano",
      "MERCADOPAGO_OAUTH_NOT_CONFIGURED",
      503
    );
  }
  try {
    assertEncryptionKey();
  } catch (error) {
    throw createError(
      `No se pueden guardar secretos: ${error.message}`,
      "SECRET_ENC_KEY_MISSING",
      500
    );
  }
}

async function saveTokens(tenantId, tokens) {
  await prisma.tenantConfig.upsert({
    where: { tenantId },
    update: {
      mercadoPagoAccessToken: encryptSecret(tokens.accessToken),
      mercadoPagoUserId: tokens.userId,
      mercadoPagoRefreshToken: tokens.refreshToken ? encryptSecret(tokens.refreshToken) : null,
      mercadoPagoTokenExpiresAt: tokens.expiresAt,
    },
    create: {
      tenantId,
      mercadoPagoAccessToken: encryptSecret(tokens.accessToken),
      mercadoPagoUserId: tokens.userId,
      mercadoPagoRefreshToken: tokens.refreshToken ? encryptSecret(tokens.refreshToken) : null,
      mercadoPagoTokenExpiresAt: tokens.expiresAt,
    },
  });
  await invalidateTenantConfigCache(tenantId);
}

async function disconnect(tenantId) {
  await prisma.tenantConfig.update({
    where: { tenantId },
    data: {
      mercadoPagoAccessToken: null,
      mercadoPagoUserId: null,
      mercadoPagoRefreshToken: null,
      mercadoPagoTokenExpiresAt: null,
    },
  });
  await invalidateTenantConfigCache(tenantId);
}

export const MercadoPagoOAuthModel = {
  /**
   * URL de autorización de MP para el comercio del panel. El `state` firmado dice
   * a qué tenant va la cuenta: el callback no tiene sesión de panel confiable (es
   * una redirección desde MP), así que sin esto cualquiera podría pegarle su
   * cuenta a un tenant ajeno, o la de otro al suyo.
   */
  connectUrl({ tenantId, userId }) {
    assertReady();
    const state = jwt.sign({ purpose: STATE_PURPOSE, tenantId, userId }, DEFAULTS.SECRET_JWT_KEY, {
      expiresIn: STATE_TTL,
    });
    return authorizationUrl(state);
  },

  /** Canjea el `code` de la vuelta de MP y deja la cuenta conectada. Devuelve el tenant. */
  async completeConnection({ code, state }) {
    assertReady();

    let claims;
    try {
      claims = jwt.verify(state, DEFAULTS.SECRET_JWT_KEY);
    } catch {
      claims = null;
    }
    if (claims?.purpose !== STATE_PURPOSE || !Number.isInteger(claims.tenantId)) {
      throw createError(
        "El link para conectar Mercado Pago venció o no es válido. Volvé a intentarlo desde Configuración",
        "MERCADOPAGO_OAUTH_STATE_INVALID",
        400
      );
    }

    const result = await exchangeCode(code);
    if (!result.ok) {
      if (result.rejected) {
        throw createError(
          "Mercado Pago no aceptó la conexión. Volvé a intentarlo desde Configuración",
          "MERCADOPAGO_OAUTH_REJECTED",
          400,
          { status: result.status, reason: result.reason }
        );
      }
      throw createError(
        "Mercado Pago no respondió. Volvé a intentarlo en un rato",
        "MERCADOPAGO_UNREACHABLE",
        502,
        { reason: result.reason }
      );
    }

    await saveTokens(claims.tenantId, result);
    log.info({ tenantId: claims.tenantId, userId: claims.userId }, "cuenta de Mercado Pago conectada");
    return claims.tenantId;
  },

  /**
   * Renueva los tokens que vencen pronto. Lo corre el cron del host
   * (scripts/refresh-mp-tokens.js). Si MP rechaza el refresh (el comercio revocó
   * el acceso), la cuenta se desconecta: un token que ya no sirve dejaría la
   * tienda ofreciendo un pago que falla.
   */
  async refreshExpiring({ now = new Date() } = {}) {
    const configs = await prisma.tenantConfig.findMany({
      where: {
        mercadoPagoRefreshToken: { not: null },
        mercadoPagoTokenExpiresAt: { lt: new Date(now.getTime() + RENEW_WITHIN_DAYS * DAY_MS) },
      },
      select: { tenantId: true, mercadoPagoRefreshToken: true },
    });

    const summary = { renewed: 0, disconnected: 0, failed: 0 };

    for (const config of configs) {
      let result;
      try {
        result = await refreshToken(decryptSecret(config.mercadoPagoRefreshToken));
      } catch (error) {
        log.error({ err: error, tenantId: config.tenantId }, "no se pudo leer el refresh token");
        summary.failed += 1;
        continue;
      }

      if (result.ok) {
        await saveTokens(config.tenantId, result);
        summary.renewed += 1;
      } else if (result.rejected) {
        await disconnect(config.tenantId);
        log.error(
          { tenantId: config.tenantId, status: result.status, reason: result.reason },
          "Mercado Pago rechazó la renovación: cuenta desconectada"
        );
        summary.disconnected += 1;
      } else {
        log.warn({ tenantId: config.tenantId, reason: result.reason }, "Mercado Pago no respondió al renovar");
        summary.failed += 1;
      }
    }

    return summary;
  },
};
