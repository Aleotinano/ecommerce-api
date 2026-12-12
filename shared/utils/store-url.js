import { DEFAULTS } from "../../config.js";

// `STORE_APP_URL` puede ser la URL de una sola tienda o, con una tienda por
// subdominio, una plantilla: `https://{slug}.omise.com.ar`. Su forma se valida al
// arrancar, en shared/schemas/env.schema.js.
export const STORE_SLUG_PLACEHOLDER = "{slug}";

const stripTrailingSlash = (url) => url.replace(/\/+$/, "");

export const isStoreUrlTemplate = (url) => /[{}]/.test(url);

// El patrón de orígenes que describe la plantilla, con la sintaxis de `ORIGINS`.
export const storeOriginPattern = (url) =>
  stripTrailingSlash(url).replace(STORE_SLUG_PLACEHOLDER, "*");

export const storeUrlFor = (slug) => {
  const base = stripTrailingSlash(DEFAULTS.STORE_APP_URL);
  if (!isStoreUrlTemplate(base)) return base;
  if (!slug) throw new Error("storeUrlFor: STORE_APP_URL es una plantilla y falta el slug");
  return base.replace(STORE_SLUG_PLACEHOLDER, slug);
};

// Con la URL de una sola tienda no se deriva nada: ese origen va en `ORIGINS`.
export const STORE_ORIGINS = isStoreUrlTemplate(DEFAULTS.STORE_APP_URL)
  ? [storeOriginPattern(DEFAULTS.STORE_APP_URL)]
  : [];
