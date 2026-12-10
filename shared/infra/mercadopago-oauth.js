/**
 * El OAuth de Mercado Pago: la app de la plataforma pide permiso para operar con la
 * cuenta de cada comercio. Va aparte de mercadopago-account.js porque usa las
 * credenciales de la plataforma, no el token del comercio.
 */
import { DEFAULTS } from "../../config.js";

// El .com sin país frena al comercio en un selector de país antes de autorizar.
const AUTH_URL = "https://auth.mercadopago.com.ar/authorization";
const TOKEN_URL = "https://api.mercadopago.com/oauth/token";
const TIMEOUT_MS = 8000;

export const isOAuthConfigured = () =>
  Boolean(DEFAULTS.MERCADOPAGO_OAUTH.CLIENT_ID && DEFAULTS.MERCADOPAGO_OAUTH.CLIENT_SECRET);

export const oauthRedirectUri = () =>
  `${DEFAULTS.BASE_URL.replace(/\/$/, "")}/mercadopago/oauth/callback`;

export function authorizationUrl(state) {
  const url = new URL(AUTH_URL);
  url.searchParams.set("client_id", DEFAULTS.MERCADOPAGO_OAUTH.CLIENT_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("platform_id", "mp");
  url.searchParams.set("state", state);
  url.searchParams.set("redirect_uri", oauthRedirectUri());
  return url.toString();
}

/**
 * Pide tokens a MP. Mismo contrato que `verifyAccessToken`: `rejected` separa "MP
 * dijo que no" (código vencido, refresh revocado) de "MP no contestó", porque lo
 * primero desconecta la cuenta y lo segundo se reintenta.
 *
 * @returns {Promise<{ok: true, accessToken: string, refreshToken: string, userId: string, expiresAt: Date} | {ok: false, rejected: boolean, status?: number, reason?: string}>}
 */
async function requestToken(grant) {
  let response;
  try {
    response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: DEFAULTS.MERCADOPAGO_OAUTH.CLIENT_ID,
        client_secret: DEFAULTS.MERCADOPAGO_OAUTH.CLIENT_SECRET,
        ...grant,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    return { ok: false, rejected: false, reason: err?.cause?.code ?? err?.name ?? err?.message };
  }

  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.access_token || !body?.user_id) {
    return {
      ok: false,
      rejected: response.status >= 400 && response.status < 500,
      status: response.status,
      reason: body?.error ?? body?.message,
    };
  }

  return {
    ok: true,
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? null,
    userId: String(body.user_id),
    expiresAt: new Date(Date.now() + Number(body.expires_in ?? 0) * 1000),
  };
}

export const exchangeCode = (code) =>
  requestToken({ grant_type: "authorization_code", code, redirect_uri: oauthRedirectUri() });

export const refreshToken = (token) =>
  requestToken({ grant_type: "refresh_token", refresh_token: token });
