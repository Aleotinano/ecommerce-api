/**
 * Envio de mensajes salientes via WhatsApp Cloud API (Meta Graph API).
 *
 * POST https://graph.facebook.com/{version}/{phone_number_id}/messages
 * con Authorization: Bearer {access_token}. En dev usamos un unico numero/token
 * desde env; en prod el token saldria por tenant.
 *
 * @see https://developers.facebook.com/docs/whatsapp/cloud-api/reference/messages
 */
import { logger } from "../../../shared/infra/logger.js";

const log = logger.child({ module: "whatsapp:graph-api" });

const GRAPH_BASE = "https://graph.facebook.com";

// El destinatario no esta en la lista de autorizados del numero de prueba.
const NOT_IN_ALLOWED_LIST = 131030;

/**
 * El mismo movil argentino con el 15. El webhook lo informa como `549` + 10
 * digitos, pero la lista de autorizados del numero de prueba de Meta lo guarda
 * como `54` + caracteristica + `15` + abonado, y compara el texto tal cual.
 * La caracteristica se asume de 3 digitos salvo el 11; una de 4 no se resuelve.
 */
const withArgentine15 = (to) => {
  const national = /^549(\d{10})$/.exec(to)?.[1];
  if (!national) return null;
  const areaLength = national.startsWith("11") ? 2 : 3;
  return `54${national.slice(0, areaLength)}15${national.slice(areaLength)}`;
};

const postText = async ({ url, token, to, text }) => {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: { body: text },
    }),
  });
  if (res.ok) return { ok: true };

  const detail = await res.text().catch(() => "");
  let code = null;
  try {
    code = JSON.parse(detail)?.error?.code ?? null;
  } catch {
    // Meta puede contestar algo que no es JSON; alcanza con el detalle crudo.
  }
  return { ok: false, status: res.status, code, detail };
};

/**
 * Envia un mensaje de texto a un destinatario.
 *
 * @param {object} p
 * @param {string} p.phoneNumberId  Numero emisor (de la marca).
 * @param {string} p.to             wa_id del destinatario.
 * @param {string} p.text           Cuerpo del mensaje.
 * @param {string} p.token          Access token (Bearer).
 * @param {string} p.apiVersion     Version del Graph API (ej. "v21.0").
 * @returns {Promise<boolean>} true si Meta acepto el envio.
 */
export async function sendTextMessage({ phoneNumberId, to, text, token, apiVersion }) {
  if (!phoneNumberId || !to || !text || !token) {
    log.warn({ phoneNumberId }, "envio omitido: faltan parametros/token");
    return false;
  }

  const url = `${GRAPH_BASE}/${apiVersion}/${phoneNumberId}/messages`;

  try {
    let result = await postText({ url, token, to, text });

    const alternative = withArgentine15(to);
    if (result.code === NOT_IN_ALLOWED_LIST && alternative) {
      result = await postText({ url, token, to: alternative, text });
    }

    if (!result.ok) {
      log.error({ status: result.status, detail: result.detail }, "envio a Graph API fallo");
      return false;
    }
    return true;
  } catch (err) {
    log.error({ err: err.message }, "error de red enviando a Graph API");
    return false;
  }
}
