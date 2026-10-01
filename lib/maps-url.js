/**
 * Coordenadas de un link de Google Maps, SIN seguir redirects ni geocodificar:
 * solo lo que el link trae escrito. Los largos casi siempre las tienen; los cortos
 * de «Compartir» (`maps.app.goo.gl`) no, y para esos devuelve null.
 */

const NUMBER = String.raw`(-?\d{1,3}(?:\.\d+)?)`;
const PAIR = new RegExp(String.raw`^\s*${NUMBER}\s*,\s*${NUMBER}\s*$`);

// El `!3d…!4d…` es el punto del lugar marcado; el `@lat,lng` es el centro de la
// pantalla, que puede estar corrido. Por eso el primero gana.
const PLACE = new RegExp(String.raw`!3d${NUMBER}!4d${NUMBER}`);
const VIEWPORT = new RegExp(String.raw`@${NUMBER},${NUMBER}`);

const QUERY_PARAMS = ["q", "query", "ll", "destination", "daddr"];

function valid(lat, lng) {
  const coords = { lat: Number(lat), lng: Number(lng) };
  if (!Number.isFinite(coords.lat) || !Number.isFinite(coords.lng)) return null;
  if (Math.abs(coords.lat) > 90 || Math.abs(coords.lng) > 180) return null;
  return coords;
}

/** @returns {{lat: number, lng: number} | null} */
export function coordsFromMapsUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }

  const path = decodeURIComponent(url.pathname);

  const place = path.match(PLACE);
  if (place) return valid(place[1], place[2]);

  for (const param of QUERY_PARAMS) {
    const pair = url.searchParams.get(param)?.match(PAIR);
    if (pair) return valid(pair[1], pair[2]);
  }

  const viewport = path.match(VIEWPORT);
  if (viewport) return valid(viewport[1], viewport[2]);

  return null;
}
