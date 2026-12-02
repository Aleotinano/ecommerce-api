/**
 * Link de Google Maps con un viaje de varias paradas encadenadas.
 *
 * Usa la **Maps URLs API** (`/maps/dir/?api=1`), que son URLs y no una API con
 * key: no hay red, ni cuenta, ni costo por request. El otro formato —el que
 * genera la app al "compartir", con un blob `data=!4m26!...`— no sirve acá: eso
 * son Feature IDs internos de Google, sin documentar y rotativos, imposibles de
 * construir desde el backend.
 *
 * Maps NO reordena las paradas: respeta el orden que reciba. Optimizarlas es la
 * Directions API, que cobra. Por eso el orden lo decide `sortByDistanceFrom`
 * (shared/utils/geo.js) antes de llegar acá.
 *
 * Módulo puro, sin efectos ni dependencias del dominio: mismo espíritu que
 * shared/utils/geo.js.
 */

// Límite de la Maps URLs API: 9 waypoints intermedios. Con el destino, 10
// paradas por link. No se parte en dos links a propósito — un repartidor con 11
// entregas encima tiene un problema de logística, no de URL.
export const MAX_ROUTE_STOPS = 10;

// ~11 cm de precisión. Más decimales solo alargan la URL, que es el recurso
// escaso cuando el link viaja adentro de un mensaje de WhatsApp.
const COORD_DECIMALS = 6;

function pointOf(value, getCoords) {
  const point = getCoords(value);

  // El `== null` va ANTES del `Number()` porque `Number(null)` es 0, no NaN: sin
  // este corte, una orden sin coordenadas pasa como (0,0) y manda al repartidor
  // al Golfo de Guinea en vez de quedar afuera de la ruta.
  if (point?.lat == null || point?.lng == null) return null;

  const lat = Number(point.lat);
  const lng = Number(point.lng);

  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

function coordString({ lat, lng }) {
  return `${lat.toFixed(COORD_DECIMALS)},${lng.toFixed(COORD_DECIMALS)}`;
}

/**
 * `included`/`omitted` salen en el resultado porque el mensaje al repartidor
 * necesita avisarle cuando sus últimas entregas no entraron en el mapa: un link
 * que silenciosamente muestra 10 de 12 paradas es peor que no tenerlo.
 *
 * Devuelve `null` cuando no hay viaje que armar (sin origen, o sin ninguna
 * parada con coordenadas), que el caller trata como "mostrá el mensaje sin
 * ruta" y no como un error.
 */
export function buildMapsRoute({ origin, stops, getCoords = (s) => s }) {
  const from = pointOf(origin, (p) => p);
  if (!from) return null;

  const points = (stops ?? [])
    .map((stop) => pointOf(stop, getCoords))
    .filter(Boolean);

  if (!points.length) return null;

  const included = points.slice(0, MAX_ROUTE_STOPS);
  const destination = included[included.length - 1];
  const waypoints = included.slice(0, -1);

  const params = new URLSearchParams({
    api: "1",
    origin: coordString(from),
    destination: coordString(destination),
    travelmode: "driving",
  });

  if (waypoints.length) {
    params.set("waypoints", waypoints.map(coordString).join("|"));
  }

  return {
    url: `https://www.google.com/maps/dir/?${params.toString()}`,
    included: included.length,
    omitted: points.length - included.length,
  };
}
