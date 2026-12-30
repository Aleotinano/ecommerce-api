import polygonClipping from "polygon-clipping";

import { logger } from "../../../shared/infra/logger.js";
import { metersToEdge, piecesOf, ringAreaKm2, haversineKm } from "../../../shared/utils/geo.js";
import { EDGE_TOLERANCE_M } from "./pricing.js";

const toPoint = ([lng, lat]) => ({ lat, lng });

function averageWidthMeters(ring) {
  let perimeterKm = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    perimeterKm += haversineKm(toPoint(ring[i]), toPoint(ring[i + 1]));
  }
  return perimeterKm ? ((2 * ringAreaKm2(ring)) / perimeterKm) * 1000 : 0;
}

function goesDeep(ring, shapes) {
  for (let i = 0; i < ring.length - 1; i++) {
    const [a, b] = [ring[i], ring[i + 1]];
    const middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    for (const point of [a, middle]) {
      if (shapes.some((shape) => metersToEdge(toPoint(point), shape) > EDGE_TOLERANCE_M)) return true;
    }
  }
  return false;
}

/**
 * Si dos zonas se pisan de verdad. Compartir el borde es válido, y al redondear los
 * puntos dos vecinas quedan metidas una en la otra por centímetros a todo lo largo: por
 * eso no alcanza con mirar la superficie, que en un borde largo suma igual que una cuadra.
 * Lo que importa es cuánto entra una en la otra.
 */
export function shapesOverlap(one, other) {
  let shared;
  try {
    shared = polygonClipping.intersection(piecesOf(one), piecesOf(other));
  } catch (err) {
    // La librería no resuelve algunas formas casi degeneradas. Mejor dejar pasar una
    // superposición, donde vale una de las dos zonas, que no dejar guardar.
    logger.warn({ err: err.message }, "no se pudo comparar dos zonas de envío");
    return false;
  }
  return shared.some(
    ([outer]) => averageWidthMeters(outer) > EDGE_TOLERANCE_M || goesDeep(outer, [one, other])
  );
}
