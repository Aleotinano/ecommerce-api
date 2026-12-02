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
