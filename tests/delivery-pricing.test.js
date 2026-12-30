import { describe, it, expect } from "vitest";
import {
  deliveryFee,
  isFreeDelivery,
  locateDelivery,
  missingToCharge,
} from "../modules/shipping/lib/pricing.js";
import { shapesOverlap } from "../modules/shipping/lib/overlap.js";
import { metersToEdge, pointInShape, ringCrossesItself } from "../shared/utils/geo.js";

const LOCAL = { lat: -31.5372, lng: -68.5253 };
const METER = 1 / 111195;

const box = (west, south, east, north) => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];
const square = (delta, { lat, lng } = LOCAL) => box(lng - delta, lat - delta, lng + delta, lat + delta);
const polygon = (...rings) => ({ type: "Polygon", coordinates: rings });
const zone = (name, shape, extra = {}) => ({
  id: name.length,
  name,
  shape,
  delivers: true,
  isActive: true,
  ...extra,
});

describe("precio del envío", () => {
  const general = { deliveryBasePrice: 1500, deliveryFarKm: null, deliveryFarExtra: null };
  const conExtra = { ...general, deliveryFarKm: 8, deliveryFarExtra: 800 };

  it("el de la zona, y si no tiene, el general; tal cual lo escribió el comercio", () => {
    expect(deliveryFee({ config: general, zone: null, km: 30 }).fee).toBe(1500);
    expect(deliveryFee({ config: general, zone: { price: null }, km: 30 }).fee).toBe(1500);
    expect(deliveryFee({ config: general, zone: { price: 2010 }, km: 30 }).fee).toBe(2010);
  });

  it("una zona en 0 es gratis, no «usa el general»", () => {
    expect(deliveryFee({ config: general, zone: { price: 0 }, km: 1 }).fee).toBe(0);
  });

  it("el extra se suma pasada la distancia, en la misma zona y también con el general", () => {
    const rawson = { price: 2000 };
    expect(deliveryFee({ config: conExtra, zone: rawson, km: 5 })).toEqual({ fee: 2000, isFar: false });
    expect(deliveryFee({ config: conExtra, zone: rawson, km: 8 })).toEqual({ fee: 2000, isFar: false });
    expect(deliveryFee({ config: conExtra, zone: rawson, km: 10 })).toEqual({ fee: 2800, isFar: true });
    expect(deliveryFee({ config: conExtra, zone: null, km: 10 })).toEqual({ fee: 2300, isFar: true });
  });

  it("gratis desde el monto justo; sin subtotal conocido nunca", () => {
    const config = { deliveryFreeFrom: 10000 };
    expect(isFreeDelivery(config, 10000)).toBe(true);
    expect(isFreeDelivery(config, 9999)).toBe(false);
    expect(isFreeDelivery(config, null)).toBe(false);
    expect(isFreeDelivery({ deliveryFreeFrom: null }, 99999)).toBe(false);
  });
});

describe("qué falta para cobrar", () => {
  const config = { deliveryOriginLat: 1, deliveryOriginLng: 1, deliveryBasePrice: 0 };

  it("local, precio, y zona de entrega o distancia", () => {
    expect(missingToCharge({}, 0)).toEqual(["ORIGIN", "PRICE", "AREA"]);
    expect(missingToCharge(config, 0)).toEqual(["AREA"]);
    expect(missingToCharge(config, 1)).toEqual([]);
    expect(missingToCharge({ ...config, deliveryMaxKm: 5 }, 0)).toEqual([]);
  });
});

describe("dónde se entrega", () => {
  const centro = zone("Centro", polygon(square(0.02)));
  const locate = (point, zones, deliveryMaxKm = null) =>
    locateDelivery({
      config: { deliveryOriginLat: LOCAL.lat, deliveryOriginLng: LOCAL.lng, deliveryMaxKm },
      zones,
      ...point,
    });
  const north = (km) => ({ lat: LOCAL.lat + km / 111.195, lng: LOCAL.lng });

  it("con zonas, solo adentro de ellas", () => {
    expect(locate(LOCAL, [centro])).toMatchObject({ covered: true, zone: { name: "Centro" } });
    expect(locate(north(5), [centro])).toMatchObject({ covered: false, reason: "OUTSIDE_ZONES" });
  });

  it("solo distancia máxima: todo el círculo, en línea recta", () => {
    expect(locate(north(4.9), [], 5)).toEqual({ covered: true, reason: null, zone: null });
    expect(locate(north(5.1), [], 5)).toMatchObject({ covered: false, reason: "MAX_DISTANCE" });
  });

  it("zonas y distancia: solo donde coinciden", () => {
    expect(locate(north(1), [centro], 1.5).covered).toBe(true);
    expect(locate(north(2), [centro], 1.5)).toMatchObject({ reason: "MAX_DISTANCE" });
    expect(locate(north(3), [centro], 5)).toMatchObject({ reason: "OUTSIDE_ZONES" });
  });

  it("«no entregás» gana siempre, y pausada no cuenta", () => {
    const peligro = zone("Peligro", polygon(square(0.005)), { delivers: false });
    for (const [zones, maxKm] of [[[centro, peligro], null], [[peligro], 5]]) {
      expect(locate(LOCAL, zones, maxKm)).toMatchObject({
        covered: false,
        reason: "NO_DELIVERY_ZONE",
        zone: { name: "Peligro" },
      });
      expect(locate(north(1), zones, maxKm).covered).toBe(true);
    }
    expect(locate(LOCAL, [centro, { ...peligro, isActive: false }]).covered).toBe(true);
  });

  it("con todas las zonas pausadas no se entrega, ni con distancia máxima", () => {
    const pausada = { ...centro, isActive: false };
    expect(locate(LOCAL, [pausada])).toMatchObject({ reason: "PAUSED_ZONE", zone: { name: "Centro" } });
    expect(locate(LOCAL, [pausada], 5).covered).toBe(false);
  });

  it("una de «no entregás» sola no habilita ninguna parte", () => {
    const peligro = zone("Peligro", polygon(square(0.005)), { delivers: false });
    expect(locate(north(1), [peligro]).covered).toBe(false);
  });

  it("a pocos metros del borde cuenta como adentro; a 20, no", () => {
    const edge = LOCAL.lat + 0.02;
    expect(locate({ lat: edge + 3 * METER, lng: LOCAL.lng }, [centro]).covered).toBe(true);
    expect(locate({ lat: edge + 20 * METER, lng: LOCAL.lng }, [centro]).covered).toBe(false);
  });

  it("esa tolerancia no agranda las de «no entregás»", () => {
    const peligro = zone("Peligro", polygon(square(0.005)), { delivers: false });
    const pegado = { lat: LOCAL.lat + 0.005 + 3 * METER, lng: LOCAL.lng };
    expect(locate(pegado, [centro, peligro]).covered).toBe(true);
  });

  it("en una rendija entre dos zonas entra en la más cercana", () => {
    const { lat, lng } = LOCAL;
    const oeste = zone("Oeste", polygon(box(lng - 0.02, lat - 0.02, lng, lat + 0.02)));
    const este = zone("Este!", polygon(box(lng + 4 * METER, lat - 0.02, lng + 0.02, lat + 0.02)));
    expect(locate({ lat, lng: lng + METER }, [este, oeste])).toMatchObject({ zone: { name: "Oeste" } });
  });
});

describe("formas con pedazos y huecos", () => {
  const far = { lat: LOCAL.lat, lng: LOCAL.lng + 0.2 };
  const shape = {
    type: "MultiPolygon",
    coordinates: [[square(0.04), square(0.01)], [square(0.02, far)]],
  };

  it("el hueco queda afuera y cada pedazo adentro", () => {
    expect(pointInShape(LOCAL, shape)).toBe(false);
    expect(pointInShape({ lat: LOCAL.lat + 0.02, lng: LOCAL.lng }, shape)).toBe(true);
    expect(pointInShape(far, shape)).toBe(true);
    expect(pointInShape({ lat: LOCAL.lat, lng: LOCAL.lng + 0.1 }, shape)).toBe(false);
  });

  it("mide los metros al borde más cercano, también el de un hueco", () => {
    const point = { lat: LOCAL.lat + 0.01 + 50 * METER, lng: LOCAL.lng };
    expect(metersToEdge(point, shape)).toBeCloseTo(50, 0);
  });

  it("detecta el borde que se cruza y acepta una forma cóncava", () => {
    expect(ringCrossesItself([[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]])).toBe(true);
    expect(ringCrossesItself([[0, 0], [2, 0], [2, 2], [1, 1], [0, 2], [0, 0]])).toBe(false);
  });
});

describe("zonas que se pisan", () => {
  const { lat, lng } = LOCAL;
  const base = polygon(box(lng, lat, lng + 0.05, lat + 0.05));
  const vecina = (metersInside) =>
    polygon(box(lng + 0.05 - metersInside * METER, lat, lng + 0.1, lat + 0.05));

  it("compartir el borde o entrar un metro es válido", () => {
    expect(shapesOverlap(base, vecina(0))).toBe(false);
    expect(shapesOverlap(base, vecina(1))).toBe(false);
  });

  it("entrar media cuadra, no", () => {
    expect(shapesOverlap(base, vecina(50))).toBe(true);
  });

  it("la misma forma, una adentro de otra y dos cruzadas se pisan", () => {
    expect(shapesOverlap(base, base)).toBe(true);
    expect(shapesOverlap(base, polygon(square(0.005, { lat: lat + 0.02, lng: lng + 0.02 })))).toBe(true);
    const cruz = polygon(box(lng + 0.02, lat - 0.02, lng + 0.03, lat + 0.07));
    expect(shapesOverlap(base, cruz)).toBe(true);
  });

  it("un bulto se detecta aunque el resto del borde apenas se roce", () => {
    const edge = lng + 0.05 - METER;
    const bulto = polygon([
      [edge, lat],
      [lng + 0.1, lat],
      [lng + 0.1, lat + 0.05],
      [edge, lat + 0.05],
      [edge, lat + 0.03],
      [edge - 80 * METER, lat + 0.03],
      [edge - 80 * METER, lat + 0.0293],
      [edge, lat + 0.0293],
      [edge, lat],
    ]);
    expect(shapesOverlap(base, bulto)).toBe(true);
  });

  it("la que llena el hueco de otra no la pisa", () => {
    const dona = polygon(square(0.04), square(0.01));
    expect(shapesOverlap(dona, polygon(square(0.01)))).toBe(false);
    expect(shapesOverlap(dona, polygon(square(0.012)))).toBe(true);
  });
});
