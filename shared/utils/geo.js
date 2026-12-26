/**
 * Módulo puro, sin efectos ni dependencias: mismo espíritu que shared/utils/phone.js.
 * No hay geocoding ni ruteo acá — eso lo resuelve `modules/shipping/lib/pricing.js`
 * aplicando un factor de corrección sobre el resultado (la calle real suele
 * ser 1.2–1.4x más larga que la línea recta).
 */

// Radio medio: para distancias de reparto urbano, el error contra el elipsoide
// real es de metros — invisible frente al factor de corrección.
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
 * El factor de corrección de `modules/shipping/lib/pricing.js` no se aplica: es una
 * constante, así que multiplicar por él no reordena nada.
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
 * Los tres de abajo trabajan sobre el anillo de un polígono GeoJSON: puntos
 * `[lng, lat]` —al revés que el resto del módulo— con el último igual al primero.
 */
export function pointInRing({ lat, lng }, ring) {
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

/** Superficie aproximada en km². Alcanza para comparar zonas de un mismo reparto. */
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

  for (let i = 0; i < ring.length - 1; i++) {
    for (let j = i + 2; j < ring.length - 1; j++) {
      const [a, b, c, d] = [ring[i], ring[i + 1], ring[j], ring[j + 1]];
      if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;
    }
  }
  return false;
}
