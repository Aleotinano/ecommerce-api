/**
 * Trae de Mercado Pago las transferencias que entraron a la cuenta del tenant y
 * las guarda como `AccountMovement`. Polling, no webhook: MP no notifica las
 * transferencias que no nacieron de un checkout propio.
 *
 * Lo disparan dos cosas: el cron del host (scripts/import-mp-movements.js) y el
 * botón "Actualizar" de la bandeja (`POST /movements/sync`). Las dos pueden correr
 * a la vez sin problema: la clave única (tenantId, source, externalId) hace que
 * importar dos veces la misma ventana no duplique nada.
 */
import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";
import { decryptSecret } from "../../../../shared/infra/crypto.js";
import { paymentClientFor } from "../../../../shared/infra/mercadopago-account.js";
import { isIncomingTransfer, toMovement } from "../lib/mercadopago.js";

const DAY_MS = 24 * 60 * 60 * 1000;
// La primera corrida no trae la historia entera: una cuenta personal de MP tiene
// miles de pagos (la de la prueba, 1276) y casi todos son de antes de usar la app.
const FIRST_RUN_DAYS = 3;
// Lo que se re-pide hacia atrás desde el último movimiento conocido. Cubre los
// pagos que MP acredita con demora y las corridas que se perdieron; los repetidos
// los descarta la clave única.
const OVERLAP_MS = DAY_MS;
const PAGE_SIZE = 50;
// Freno de mano: con la ventana acotada no debería acercarse nunca. Si se llega,
// algo está mal (una ventana absurda, MP devolviendo siempre lo mismo) y es mejor
// cortar que quedarse paginando.
const MAX_PAGES = 40;

/** Token descifrado e id de la cuenta de MP del tenant, o un 409 si no conectó. */
async function getTenantAccount(tenantId) {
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

async function windowStart(tenantId, now) {
  const last = await prisma.accountMovement.aggregate({
    where: { tenantId, source: "MERCADOPAGO" },
    _max: { receivedAt: true },
  });

  const lastAt = last._max.receivedAt;
  return lastAt
    ? new Date(lastAt.getTime() - OVERLAP_MS)
    : new Date(now.getTime() - FIRST_RUN_DAYS * DAY_MS);
}

async function fetchWindow(client, begin, end) {
  const payments = [];
  let offset = 0;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const response = await client.search({
      options: {
        sort: "date_created",
        criteria: "desc",
        range: "date_created",
        begin_date: begin.toISOString(),
        end_date: end.toISOString(),
        limit: PAGE_SIZE,
        offset,
      },
    });

    const results = response?.results ?? [];
    payments.push(...results);
    offset += results.length;

    // Se pagina contra `paging.total` y no contra el `limit` pedido: MP puede
    // devolver menos de lo que se le pidió (en la prueba devolvió 3 de 10).
    const total = response?.paging?.total ?? 0;
    if (results.length === 0 || offset >= total) break;
  }

  return payments;
}

/**
 * @param {boolean} [p.dryRun] no escribe: devuelve lo que se importaría
 * @returns {{ fetched: number, matched: number, created: number, movements?: Array }}
 */
export async function importMovements({ tenantId, dryRun = false, now = new Date() }) {
  const account = await getTenantAccount(tenantId);
  const begin = await windowStart(tenantId, now);

  let payments;
  try {
    payments = await fetchWindow(paymentClientFor(account.accessToken), begin, now);
  } catch (error) {
    // El SDK lanza el cuerpo de la respuesta de MP tal cual (sin `statusCode`),
    // así que sin esto un token revocado saldría como un 500 genérico.
    const status = error?.status ?? error?.cause?.status;
    if (status === 401 || status === 403) {
      throw createError(
        "Mercado Pago rechazó el token guardado (¿se regeneraron las credenciales?): volvé a cargarlo",
        "MERCADOPAGO_TOKEN_INVALID",
        409
      );
    }
    throw createError(
      "No se pudo consultar Mercado Pago",
      "MERCADOPAGO_UNREACHABLE",
      502,
      { reason: error?.message ?? error?.code }
    );
  }

  const movements = payments
    .filter((payment) => isIncomingTransfer(payment, account.userId))
    .map((payment) => toMovement(payment, tenantId));

  if (dryRun) {
    return { fetched: payments.length, matched: movements.length, created: 0, movements };
  }

  const { count } = movements.length
    ? await prisma.accountMovement.createMany({ data: movements, skipDuplicates: true })
    : { count: 0 };

  return { fetched: payments.length, matched: movements.length, created: count };
}
