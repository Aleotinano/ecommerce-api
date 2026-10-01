/**
 * Protocolo de las URLs que guardamos y que el front termina poniendo en un `href`.
 *
 * POR QUÉ ESTO EXISTE: `z.string().url()` de zod 4 **no filtra el protocolo**.
 * Valida con `new URL()`, y `new URL("javascript:alert(1)")` parsea sin error, asi
 * que un campo declarado `.url()` acepta `javascript:` y `data:text/html,...` con
 * un 200. Del otro lado, React escapa el texto que renderiza pero no mira el
 * contenido de un `href`: `<a href="javascript:...">` ejecuta. Entre las dos cosas
 * quedaba un XSS almacenado en los campos de redes del tenant, que se dispara en
 * el navegador de cualquiera que visite el storefront.
 *
 * No borrar los `.refine(isHttpUrl)` por redundantes con `.url()`: no lo son.
 *
 * Espejo de `safeExternalHref` en packages/shared/lib/url.ts del frontend. Son
 * repos separados y las dos copias se mueven juntas; esta es la que manda, porque
 * es la que decide qué se guarda.
 */

const SAFE_PROTOCOLS = ["http:", "https:"];

/** `true` solo si es una URL absoluta http(s). */
export function isHttpUrl(value) {
  if (typeof value !== "string") return false;

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }

  return SAFE_PROTOCOLS.includes(url.protocol);
}
