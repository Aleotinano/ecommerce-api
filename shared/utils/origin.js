// Orígenes de desarrollo local. Vive acá y no dentro de shared/middleware/cors.js porque
// lo consultan dos lugares que TIENEN que coincidir: el bypass de CORS y los
// atributos de la cookie del carrito de invitado (modules/cart/guest-cart.middleware.js). Si
// uno acepta un origen que el otro considera ajeno, el catálogo carga pero el
// carrito se vacía solo, que es el peor de los dos síntomas: parece intermitente.
//
// El subdominio importa porque es la forma de entrar a un tenant en desarrollo:
// el storefront resuelve el slug desde el host, así que `mesa-dulce.localhost:3000`
// abre esa tienda sin tocar ninguna env. Se admite UN nivel a propósito:
// `evil.com.localhost` no entra, y con `?` en vez de `*` la superficie es la
// mínima que el storefront necesita.
//
// `127.0.0.1` va aparte: es una IP, no un nombre, y no lleva subdominios.
const LOCALHOST_ORIGIN = /^https?:\/\/(?:[a-z0-9-]+\.)?localhost(?::\d+)?$/i;
const LOOPBACK_ORIGIN = /^https?:\/\/127\.0\.0\.1(?::\d+)?$/;

export const isLocalhostOrigin = (origin) =>
  LOCALHOST_ORIGIN.test(origin) || LOOPBACK_ORIGIN.test(origin);

// ¿Este origen cruza de site respecto a la API en desarrollo?
//
// La API local vive en `localhost` (o `127.0.0.1`), así que SÓLO esos dos son el
// mismo site — el puerto no cuenta, el subdominio SÍ. Todo lo demás cruza:
// `mesa-dulce.localhost:3000`, el hostname del Funnel, un panel en Vercel apuntado
// a la base local. En todos esos casos una cookie `SameSite=Strict|Lax` no viaja, y
// el browser la descarta en silencio: el login devuelve 200 y la request siguiente
// sale 401, sin un solo error que lo explique.
//
// La contraparte es `secure: true`, que sobre `http://localhost` funciona igual
// porque Chrome y Firefox tratan a localhost como contexto seguro. Lo que NO
// funciona es entrar a la API por IP de LAN (`http://192.168.0.10:4000`, un celular
// en la red): ahí `Secure` descarta la cookie y no hay combinación que sirva sin
// TLS local.
export const isDevCrossSiteOrigin = (origin) => {
  if (!origin) return false;
  return !/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin);
};

// ─────────────────────────────────────────────────────────────────────────────
// Entradas de ORIGINS: origen exacto o patrón de subdominio
//
// Una entrada es un origen exacto (`https://panel.omise.com.ar`) o un patrón de
// subdominio (`https://*.omise.com.ar`). El patrón existe porque cada tienda es
// un subdominio distinto: sin él, dar de alta un cliente obliga a editar el
// `.env` y reiniciar el backend.
//
// `ORIGINS` es la defensa de CSRF y no una lista de lectura (ver el comentario
// largo de shared/middleware/cors.js), así que el patrón afloja lo mínimo:
//
//   - el esquema es parte del patrón: `https://*.d.com` no acepta `http://`;
//   - el puerto también: si el patrón no lo lleva, el origen tampoco;
//   - `*` es UN label y no puede contener puntos, así que `a.b.omise.com.ar`
//     queda afuera — que es además hasta donde llega el Universal SSL gratis de
//     Cloudflare;
//   - `*` sólo va al principio: `https://tienda.*.com.ar` no es un patrón.
//
// Y el sufijo tiene que ser un dominio registrable. Acá no hay una Public Suffix
// List —una dependencia entera para una lista de dos entradas—, pero sí la
// guarda que tapa el error que importa: un sufijo de dos labels cuyo primero es
// un SLD genérico (`*.com.ar`, `*.co.uk`) abriría medio internet a operar el
// panel. Eso se rechaza al arrancar, en shared/schemas/env.schema.js, y no en silencio:
// un wildcard mal puesto que se descarta sin avisar deja el mismo síntoma que no
// haberlo escrito, y el que lo escribió cree que está cubierto.
//
// `*.midominio.com` sí pasa: es la forma legítima de dos labels.
const WILDCARD_ENTRY = /^(https?):\/\/\*\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)(:\d+)?$/i;
const ORIGIN_SHAPE = /^(https?):\/\/([a-z0-9.-]+)(:\d+)?$/i;
const SINGLE_LABEL = /^[a-z0-9-]+$/i;
const GENERIC_SLD = new Set(["com", "net", "org", "edu", "gov", "gob", "co"]);

// El header `Origin` que manda el browser NUNCA lleva barra final, así que un
// `ORIGINS=https://panel.com/` no matchea nunca y el panel queda afuera sin
// decir por qué. Se normaliza acá en vez de pedirle precisión al que escribe
// el `.env`. El filtro de vacíos tolera comas colgadas y espacios sueltos.
//
// Vive en este helper y no en config.js porque lo leen dos lugares: el que
// arma `DEFAULTS.ORIGINS` y el que valida la variable al arrancar
// (shared/schemas/env.schema.js). Partirla de dos maneras distintas haría que el
// validador aprobara entradas que el middleware no usa.
export const parseOriginList = (raw) =>
  raw
    ? raw
        .split(",")
        .map((origin) => origin.trim().replace(/\/+$/, ""))
        .filter(Boolean)
    : [];

export const isWildcardEntry = (entry) => entry.includes("*");

// Devuelve `{ pattern }` o `{ error }`. El motivo se propaga al mensaje de
// arranque: "no es un patrón válido" no le dice a nadie qué corregir.
export const parseOriginPattern = (entry) => {
  const match = WILDCARD_ENTRY.exec(entry);
  if (!match) {
    return {
      error:
        `"${entry}" no es un patrón de subdominio válido. La forma es ` +
        "esquema://*.dominio.tld, con el * como primer label y sin puntos " +
        'adentro (ej. "https://*.omise.com.ar").',
    };
  }

  const [, scheme, suffix, port = ""] = match;
  const labels = suffix.toLowerCase().split(".");

  if (labels.length === 2 && GENERIC_SLD.has(labels[0])) {
    return {
      error:
        `"${entry}" abre un sufijo público entero: cualquiera que registre un ` +
        `dominio bajo "${suffix}" podría operar el panel con la sesión del ` +
        "admin. El patrón tiene que colgar de un dominio propio " +
        '(ej. "https://*.omise.com.ar").',
    };
  }

  return {
    pattern: { scheme: scheme.toLowerCase(), suffix: labels.join("."), port },
  };
};

// Separa la lista una sola vez, al montar el middleware, en vez de recompilar
// las regex en cada request.
export const compileOrigins = (acceptedOrigins = []) => {
  const exact = [];
  const patterns = [];

  for (const entry of acceptedOrigins) {
    if (!isWildcardEntry(entry)) {
      exact.push(entry);
      continue;
    }
    // Un patrón inválido ya frenó el arranque (shared/schemas/env.schema.js valida la
    // variable en todo entorno); el descarte de acá es para las listas que se
    // arman a mano y no pasan por el schema, como las de los tests.
    const { pattern } = parseOriginPattern(entry);
    if (pattern) patterns.push(pattern);
  }

  return { exact, patterns };
};

export const matchesOrigin = (origin, { exact = [], patterns = [] } = {}) => {
  if (!origin) return false;
  if (exact.includes(origin)) return true;
  if (patterns.length === 0) return false;

  const match = ORIGIN_SHAPE.exec(origin);
  if (!match) return false;

  const [, rawScheme, rawHost, port = ""] = match;
  const scheme = rawScheme.toLowerCase();
  const host = rawHost.toLowerCase();

  return patterns.some((pattern) => {
    if (scheme !== pattern.scheme || port !== pattern.port) return false;
    if (!host.endsWith(`.${pattern.suffix}`)) return false;

    const label = host.slice(0, -(pattern.suffix.length + 1));
    return SINGLE_LABEL.test(label);
  });
};
