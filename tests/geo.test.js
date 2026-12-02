import { describe, it, expect } from "vitest";
import { haversineKm, sortByDistanceFrom } from "../shared/utils/geo.js";

// Plaza de Mayo (CABA) y Aeroparque: distancia real conocida, ~7.4 km en
// línea recta. Sirve de control contra un error de fórmula (radianes,
// cuadrantes) sin depender de ningún servicio externo.
const PLAZA_DE_MAYO = { lat: -34.6083, lng: -58.3712 };
const AEROPARQUE = { lat: -34.5592, lng: -58.4156 };

describe("haversineKm", () => {
  it("mismo punto → 0", () => {
    expect(haversineKm(PLAZA_DE_MAYO, PLAZA_DE_MAYO)).toBe(0);
  });

  it("distancia conocida entre dos puntos de CABA, dentro de un margen razonable", () => {
    const km = haversineKm(PLAZA_DE_MAYO, AEROPARQUE);
    expect(km).toBeGreaterThan(6);
    expect(km).toBeLessThan(9);
  });

  it("es simétrica", () => {
    const ida = haversineKm(PLAZA_DE_MAYO, AEROPARQUE);
    const vuelta = haversineKm(AEROPARQUE, PLAZA_DE_MAYO);
    expect(ida).toBeCloseTo(vuelta, 10);
  });

  it("cruzando el meridiano no rompe (Groenwich, 0°)", () => {
    const oeste = { lat: 51.5, lng: -0.1 };
    const este = { lat: 51.5, lng: 0.1 };
    const km = haversineKm(oeste, este);
    expect(km).toBeGreaterThan(0);
    expect(km).toBeLessThan(30);
  });
});

describe("sortByDistanceFrom", () => {
  const ORIGEN = { lat: -31.5372, lng: -68.525 };
  const cerca = { id: 1, lat: -31.538, lng: -68.526 };
  const media = { id: 2, lat: -31.55, lng: -68.54 };
  const lejos = { id: 3, lat: -31.62, lng: -68.61 };

  it("nearest ordena de más cerca a más lejos", () => {
    const orden = sortByDistanceFrom(ORIGEN, [lejos, cerca, media], "nearest");
    expect(orden.map((p) => p.id)).toEqual([1, 2, 3]);
  });

  it("farthest es exactamente el inverso", () => {
    const orden = sortByDistanceFrom(ORIGEN, [cerca, lejos, media], "farthest");
    expect(orden.map((p) => p.id)).toEqual([3, 2, 1]);
  });

  it("no muta el array original", () => {
    const original = [lejos, cerca, media];
    sortByDistanceFrom(ORIGEN, original, "nearest");
    expect(original.map((p) => p.id)).toEqual([3, 1, 2]);
  });

  it("lista vacía y un solo punto no rompen", () => {
    expect(sortByDistanceFrom(ORIGEN, [], "nearest")).toEqual([]);
    expect(sortByDistanceFrom(ORIGEN, [cerca], "farthest")).toEqual([cerca]);
  });

  it("getCoords permite ordenar objetos que guardan el punto con otro nombre", () => {
    const ordenes = [
      { id: 10, addressLat: -31.62, addressLng: -68.61 },
      { id: 11, addressLat: -31.538, addressLng: -68.526 },
    ];

    const orden = sortByDistanceFrom(ORIGEN, ordenes, "nearest", (o) => ({
      lat: o.addressLat,
      lng: o.addressLng,
    }));

    expect(orden.map((o) => o.id)).toEqual([11, 10]);
  });

  it("con distancias empatadas conserva el orden de entrada", () => {
    const a = { id: "a", lat: -31.54, lng: -68.53 };
    const b = { id: "b", lat: -31.54, lng: -68.53 };
    expect(sortByDistanceFrom(ORIGEN, [a, b], "nearest").map((p) => p.id)).toEqual(["a", "b"]);
  });
});
