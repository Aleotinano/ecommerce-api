import { DEFAULTS } from "../../config.js";
import { logger } from "../infra/logger.js";

// Errores de Prisma que son del cliente y no del server. Los services chequean
// antes (nombre repetido, registro inexistente), pero dos requests simultáneos
// pasan los dos el chequeo y el segundo choca contra la base: sin esto salía un
// 500 enmascarado en vez del 409/404 que hubiera dado un request solo.
const PRISMA_CLIENT_ERRORS = {
  P2002: { statusCode: 409, code: "ALREADY_EXISTS", message: "Ya existe un registro con esos datos" },
  P2025: { statusCode: 404, code: "NOT_FOUND", message: "El registro no existe" },
};

function translatePrismaError(err) {
  const known = !err.statusCode && PRISMA_CLIENT_ERRORS[err.code];
  if (!known) return err;

  const translated = new Error(known.message);
  translated.statusCode = known.statusCode;
  translated.code = known.code;
  const fields = err.meta?.target;
  if (fields) translated.details = { fields };
  return translated;
}

export function errorHandler(rawErr, req, res, _next) {
  const err = translatePrismaError(rawErr);
  const statusCode = err.statusCode || 500;
  const code = err.code || "INTERNAL_ERROR";
  const isProd = DEFAULTS.NODE_ENV === "production";

  // Un 4xx es el cliente pidiendo mal, no el server fallando: loguearlo en
  // `error` iguala un 404 de una ruta inexistente con una caída de la base, y el
  // resultado es que el nivel `error` deja de significar nada. Los 5xx —lo único
  // que hay que salir a mirar— quedan solos en su nivel.
  const reqLog = req.log ?? logger;
  const isServerError = statusCode >= 500;
  const level = isServerError ? "error" : "warn";

  // El stack entra sólo en los 5xx. En un 404 de ruta inexistente son ocho
  // líneas siempre iguales (`notFoundHandler` y el router de Express): cero
  // información, ~1,5 KB por request. Con el hostname público bajo escaneo
  // automatizado constante ese ruido empuja los logs útiles fuera de la rotación
  // (`10m` × 3 en docker-compose.prod.yml). De los 4xx queda el mensaje y, si lo
  // hay, `details` —lo que arma zod en un 400 y dice qué campo falló—.
  // La clave sigue siendo `err`, que es donde se lee el mensaje: pino igual la
  // normaliza y al objeto plano le agrega `type: "Object"` y `stack: ""`, 25
  // bytes fijos contra las ocho líneas de antes.
  reqLog[level](
    {
      err: isServerError
        ? err
        : {
            message: err.message,
            ...(err.details !== undefined ? { details: err.details } : {}),
          },
      code,
      path: req.path,
      statusCode,
    },
    "request error"
  );

  const message =
    isProd && statusCode === 500 ? "Error interno del servidor" : err.message;

  res.status(statusCode).json({
    error: {
      message,
      code,
      ...(err.details !== undefined ? { details: err.details } : {}),
    },
  });
}

export function notFoundHandler(req, res, next) {
  const error = new Error("Ruta no encontrada");
  error.statusCode = 404;
  error.code = "NOT_FOUND";
  error.message = `ruta: ${req.originalUrl}`;
  next(error);
}
