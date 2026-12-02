import { describe, it, expect } from "vitest";
import { buildMapsRoute, MAX_ROUTE_STOPS } from "../modules/_frozen/dispatch/maps-route.js";

const LOCAL = { lat: -31.5372, lng: -68.525 };
const A = { lat: -31.54, lng: -68.53 };
const B = { lat: -31.55, lng: -68.54 };
const C = { lat: -31.56, lng: -68.55 };

/** Los params vuelven decodificados, que es como los lee Google. */
function paramsOf(url) {
  return new URL(url).searchParams;
}

describe("buildMapsRoute", () => {
  it("una sola parada va como destination, sin waypoints", () => {
    const route = buildMapsRoute({ origin: LOCAL, stops: [A] });
    const params = paramsOf(route.url);

    expect(params.get("origin")).toBe("-31.537200,-68.525000");
    expect(params.get("destination")).toBe("-31.540000,-68.530000");
    expect(params.has("waypoints")).toBe(false);
    expect(route).toMatchObject({ included: 1, omitted: 0 });
  });

  it("con tres paradas, las dos primeras son waypoints y la última el destino", () => {
    const route = buildMapsRoute({ origin: LOCAL, stops: [A, B, C] });
    const params = paramsOf(route.url);

    expect(params.get("waypoints")).toBe("-31.540000,-68.530000|-31.550000,-68.540000");
    expect(params.get("destination")).toBe("-31.560000,-68.550000");
    expect(route).toMatchObject({ included: 3, omitted: 0 });
  });

  it("siempre pide travelmode driving (two-wheeler solo existe en unos pocos países)", () => {
    const route = buildMapsRoute({ origin: LOCAL, stops: [A] });
    expect(paramsOf(route.url).get("travelmode")).toBe("driving");
    expect(paramsOf(route.url).get("api")).toBe("1");
  });

  it("el separador de waypoints viaja escapado, no crudo", () => {
    const route = buildMapsRoute({ origin: LOCAL, stops: [A, B, C] });
    expect(route.url).toContain("%7C");
    expect(route.url).not.toContain("|");
  });

  it("más de 10 paradas: el link cubre las primeras 10 y avisa cuántas quedaron afuera", () => {
    const doce = Array.from({ length: 12 }, (_, i) => ({
      lat: -31.54 - i / 100,
      lng: -68.53 - i / 100,
    }));

    const route = buildMapsRoute({ origin: LOCAL, stops: doce });

    expect(route.included).toBe(MAX_ROUTE_STOPS);
    expect(route.omitted).toBe(2);
    // 9 waypoints + el destino: el límite de la Maps URLs API.
    expect(paramsOf(route.url).get("waypoints").split("|")).toHaveLength(9);
  });

  it("sin origen no hay viaje que armar", () => {
    expect(buildMapsRoute({ origin: null, stops: [A] })).toBeNull();
    expect(buildMapsRoute({ origin: { lat: null, lng: null }, stops: [A] })).toBeNull();
  });

  it("sin paradas con coordenadas devuelve null en vez de un link al local", () => {
    expect(buildMapsRoute({ origin: LOCAL, stops: [] })).toBeNull();
    expect(buildMapsRoute({ origin: LOCAL, stops: [{ lat: null, lng: null }] })).toBeNull();
  });

  it("las paradas sin coordenadas se saltean sin romper las que sí tienen", () => {
    const route = buildMapsRoute({ origin: LOCAL, stops: [A, { lat: null, lng: null }, B] });

    expect(route.included).toBe(2);
    expect(paramsOf(route.url).get("destination")).toBe("-31.550000,-68.540000");
  });

  it("getCoords lee el punto de una orden, que lo guarda como addressLat/Lng", () => {
    const orders = [{ id: 1, addressLat: -31.54, addressLng: -68.53 }];

    const route = buildMapsRoute({
      origin: LOCAL,
      stops: orders,
      getCoords: (o) => ({ lat: o.addressLat, lng: o.addressLng }),
    });

    expect(paramsOf(route.url).get("destination")).toBe("-31.540000,-68.530000");
  });
});
