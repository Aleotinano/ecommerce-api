/**
 * Límites del catálogo en la demo pública. Van después de `requirePermission`, que
 * es el que deja `req.isDemo`: en cualquier otro tenant no hacen nada.
 */
import { createError } from "../../shared/utils/error.js";
import { getRedis } from "../../shared/infra/redis.js";
import { logger } from "../../shared/infra/logger.js";

const log = logger.child({ module: "demo" });

// Lo que un visitante crea se ve en la tienda pública hasta el reset nocturno: el
// tope por IP frena al que juega de más y el global, al que rota IPs.
export const DEMO_DAILY_LIMIT_PER_IP = 3;
export const DEMO_DAILY_LIMIT_GLOBAL = 30;

const LABELS = { products: "productos", categories: "categorías", variants: "variantes" };

// Sin Redis (dev y tests) se cuenta en memoria: es un solo proceso, alcanza.
const memory = new Map();

// El día es el de Argentina y no el UTC, para que el cupo se renueve con el reset
// de las 04:30 y no a las 21 del día anterior.
const today = () =>
  new Date().toLocaleDateString("sv-SE", { timeZone: "America/Argentina/Buenos_Aires" });

async function readCounts(keys) {
  const redis = getRedis();
  if (!redis) return keys.map((key) => memory.get(key) ?? 0);
  const values = await redis.mget(...keys);
  return values.map((value) => Number(value ?? 0));
}

async function bumpCounts(keys) {
  const redis = getRedis();
  if (!redis) {
    for (const key of keys) memory.set(key, (memory.get(key) ?? 0) + 1);
    return;
  }
  const tx = redis.multi();
  for (const key of keys) tx.incr(key).expire(key, 2 * 24 * 60 * 60);
  await tx.exec();
}

/**
 * Cupo diario de altas de `resource` en la demo. Solo se descuenta lo que se creó
 * de verdad: un alta que rebota por validación no gasta cupo.
 */
export const demoDailyQuota = (resource) => async (req, res, next) => {
  if (!req.isDemo) return next();

  const day = today();
  const ipKey = `demo:quota:${resource}:${day}:${req.ip}`;
  const globalKey = `demo:quota:${resource}:${day}`;

  try {
    const [byIp, global] = await readCounts([ipKey, globalKey]);
    if (byIp >= DEMO_DAILY_LIMIT_PER_IP || global >= DEMO_DAILY_LIMIT_GLOBAL) {
      const error = createError(
        `En la demo se pueden crear hasta ${DEMO_DAILY_LIMIT_PER_IP} ${LABELS[resource]} por día. Volvé mañana: la demo se reinicia cada noche.`,
        "DEMO_LIMIT_REACHED",
        429
      );
      error.details = { resource, limit: DEMO_DAILY_LIMIT_PER_IP };
      return next(error);
    }

    res.on("finish", () => {
      if (res.statusCode >= 300) return;
      bumpCounts([ipKey, globalKey]).catch((err) =>
        log.warn({ err, resource }, "no se pudo descontar el cupo de la demo")
      );
    });
    next();
  } catch (error) {
    next(error);
  }
};

const FREE_TEXT_FIELDS = ["name", "description"];

/**
 * En la demo no se cambian nombres ni descripciones de lo que ya existe: se ven en
 * la tienda pública hasta el reset, y son la vía para dejar spam o algo ofensivo.
 * Precio, stock, categoría y activo/inactivo se siguen editando.
 */
export function demoLockFreeText(req, _res, next) {
  if (!req.isDemo) return next();
  if (!FREE_TEXT_FIELDS.some((field) => req.body?.[field] !== undefined)) return next();

  next(
    createError(
      "En la demo no se pueden cambiar nombres ni descripciones",
      "DEMO_READ_ONLY",
      403
    )
  );
}

const IMAGE_FIELDS = ["img", "imageUrl"];
const touchesImage = (body) => IMAGE_FIELDS.some((field) => body?.[field] !== undefined);

/**
 * Las fotos de la demo no se tocan por ninguna vía: `uploadImage` frena el archivo y
 * esto, el link y el `null` que la borra. El reset no las repone, así que una foto
 * cambiada quedaría en la tienda pública hasta que alguien la vuelva a cargar.
 */
export function demoLockImage(req, _res, next) {
  if (!req.isDemo) return next();

  const variants = Array.isArray(req.body?.variants) ? req.body.variants : [];
  if (!touchesImage(req.body) && !variants.some(touchesImage)) return next();

  next(createError("En la demo no se pueden cambiar las fotos", "DEMO_READ_ONLY", 403));
}

/** Lo borrado vuelve con el reset, pero sin su foto: en la demo se desactiva. */
export function demoLockDelete(req, _res, next) {
  if (!req.isDemo) return next();

  next(
    createError(
      "En la demo no se puede eliminar: podés desactivarlo para que no se vea en la tienda",
      "DEMO_READ_ONLY",
      403
    )
  );
}
