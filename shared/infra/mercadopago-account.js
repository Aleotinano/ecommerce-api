/**
 * La cuenta de Mercado Pago DEL TENANT: con su propio token se leen las
 * transferencias que entran a su alias y se cobra el checkout online. No hay token
 * de plataforma: la plata va directo a la cuenta del comercio.
 */
import { MercadoPagoConfig, Payment, Preference } from "mercadopago";

const MP_API = "https://api.mercadopago.com";
const TIMEOUT_MS = 5000;

/**
 * Le pregunta a MP de quién es el token, antes de guardarlo.
 *
 * Existe por lo que pasó al probar esto por primera vez: el panel de developers de
 * MP te deja logueado con un usuario de PRUEBA sin que se note, y su token funciona
 * perfecto pero lee una cuenta ficticia. Guardado sin chequear, la bandeja quedaba
 * vacía para siempre y nadie sabía por qué. La Public Key, que también empieza con
 * `APP_USR-`, es la otra confusión típica: esa la rechaza MP con un 401.
 *
 * Mismo contrato que `verifyCredentials` de shared/storage/credentials.js: `rejected` separa
 * "MP dijo que no" de "MP no contestó", que son errores distintos para quien carga
 * el token.
 *
 * @returns {Promise<{ok: true, userId: string, nickname: string | null, email: string | null} | {ok: false, rejected: boolean, testUser?: boolean, status?: number, reason?: string}>}
 */
export async function verifyAccessToken(accessToken) {
  let response;
  try {
    response = await fetch(`${MP_API}/users/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    return { ok: false, rejected: false, reason: err?.cause?.code ?? err?.name ?? err?.message };
  }

  if (!response.ok) {
    return { ok: false, rejected: true, status: response.status };
  }

  const me = await response.json().catch(() => null);
  if (!me?.id) {
    return { ok: false, rejected: true, status: response.status, reason: "respuesta sin id" };
  }

  if (Array.isArray(me.tags) && me.tags.includes("test_user")) {
    return { ok: false, rejected: true, testUser: true };
  }

  return {
    ok: true,
    userId: String(me.id),
    nickname: me.nickname ?? null,
    email: me.email ?? null,
  };
}

function configFor(accessToken) {
  return new MercadoPagoConfig({ accessToken, options: { timeout: TIMEOUT_MS } });
}

/** Cliente de pagos con el token (ya descifrado) de un tenant. */
export function paymentClientFor(accessToken) {
  return new Payment(configFor(accessToken));
}

/** Cliente de preferencias de checkout con el token (ya descifrado) de un tenant. */
export function preferenceClientFor(accessToken) {
  return new Preference(configFor(accessToken));
}
