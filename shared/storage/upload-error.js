import { logger } from "../infra/logger.js";
import { createError } from "../utils/error.js";

const log = logger.child({ module: "storage" });

const REJECTED_FILE = /invalid image file|file size too large/i;

/**
 * Traduce el fallo del proveedor a algo que el comercio pueda entender. El motivo real queda solo en el log: trae la
 * `api_key` y no le dice nada a quien lo lee.
 *
 * Es 503 y no 500 porque `errorHandler` tapa el mensaje de los 500 en producción.
 */
export function uploadError(err, { tenantId, cloudName, message, rejectedMessage }) {
  const reason = err?.error?.message ?? err?.message;
  const status = err?.error?.http_code ?? err?.http_code;

  if (REJECTED_FILE.test(reason ?? "")) {
    log.warn({ tenantId, cloudName, status, reason }, "el proveedor rechazó el archivo");
    return createError(rejectedMessage, "UPLOAD_FILE_REJECTED", 400);
  }

  log.error({ tenantId, cloudName, status, reason }, "falló la subida al proveedor");
  return createError(message, "UPLOAD_FAILED", 503);
}
