/**
 * Módulo puro, sin efectos ni dependencias: mismo espíritu que shared/utils/phone.js.
 * No hay geocoding ni ruteo acá: las distancias son en línea recta.
 */

// Radio medio: para distancias de reparto urbano, el error contra el elipsoide
// real es de metros.
const EARTH_RADIUS_KM = 6371;

function toRadians(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineKm(from, to) {
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);

  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

  return EARTH_RADIUS_KM * c;
}

/**
 * Ordena por distancia al origen. NO arma la ruta más corta —eso es el problema
 * del viajante— sino el heurístico que el negocio pidió: "me voy alejando del
 * local" (`nearest`) o "voy hasta lo más lejos y vuelvo repartiendo"
 * (`farthest`), que deja al repartidor cerca del local para la próxima tanda.
 *
 * `getCoords` evita que el caller tenga que mapear a {lat,lng} y después volver
 * a su forma original — las órdenes traen el punto en `addressLat`/`addressLng`.
 */
export function sortByDistanceFrom(origin, points, direction = "nearest", getCoords = (p) => p) {
  const sign = direction === "farthest" ? -1 : 1;

  return [...(points ?? [])].sort(
    (a, b) =>
      sign * (haversineKm(origin, getCoords(a)) - haversineKm(origin, getCoords(b)))
  );
}

/**
 * Desde acá, los anillos son de GeoJSON: puntos `[lng, lat]` —al revés que el resto del
 * módulo— con el último igual al primero.
 */
function pointInRing({ lat, lng }, ring) {
  let inside = false;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    if (y1 > lat !== y2 > lat && lng < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) {
      inside = !inside;
    }
  }
  return inside;
}

/** Las piezas de un Polygon o MultiPolygon de GeoJSON: `[borde, ...huecos]` cada una. */
export const piecesOf = (shape) =>
  shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates;

export function pointInShape(point, shape) {
  return piecesOf(shape).some(
    ([outer, ...holes]) =>
      pointInRing(point, outer) && !holes.some((hole) => pointInRing(point, hole))
  );
}

/** Metros del punto al borde más cercano de la forma, esté adentro o afuera. */
export function metersToEdge({ lat, lng }, shape) {
  const perLat = toRadians(1) * EARTH_RADIUS_KM * 1000;
  const perLng = perLat * Math.cos(toRadians(lat));
  let best = Infinity;

  for (const ring of piecesOf(shape).flat()) {
    for (let i = 0; i < ring.length - 1; i++) {
      const ax = (ring[i][0] - lng) * perLng;
      const ay = (ring[i][1] - lat) * perLat;
      const dx = (ring[i + 1][0] - lng) * perLng - ax;
      const dy = (ring[i + 1][1] - lat) * perLat - ay;
      const length2 = dx * dx + dy * dy;
      const t = length2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length2)) : 0;
      best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
  }
  return best;
}

/** Superficie aproximada en km². */
export function ringAreaKm2(ring) {
  const [lng0, lat0] = ring[0];
  const kmPerDegree = toRadians(1) * EARTH_RADIUS_KM;
  const flat = ring.map(([lng, lat]) => [
    (lng - lng0) * kmPerDegree * Math.cos(toRadians(lat0)),
    (lat - lat0) * kmPerDegree,
  ]);

  let twice = 0;
  for (let i = 0; i < flat.length - 1; i++) {
    twice += flat[i][0] * flat[i + 1][1] - flat[i + 1][0] * flat[i][1];
  }
  return Math.abs(twice) / 2;
}

/** Si dos lados se cruzan. Que se toquen en un punto no cuenta. */
export function ringCrossesItself(ring) {
  const side = (a, b, c) =>
    Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  // Compara cada lado contra todos los demás: descartar por recuadro primero es lo que
  // deja revisar un límite de miles de puntos sin trabar el proceso.
  const apart = (a, b, c, d, axis) =>
    Math.max(a[axis], b[axis]) < Math.min(c[axis], d[axis]) ||
    Math.max(c[axis], d[axis]) < Math.min(a[axis], b[axis]);

  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    for (let j = i + 2; j < ring.length - 1; j++) {
      const c = ring[j];
      const d = ring[j + 1];
      if (apart(a, b, c, d, 0) || apart(a, b, c, d, 1)) continue;
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
  }
  return false;
}
