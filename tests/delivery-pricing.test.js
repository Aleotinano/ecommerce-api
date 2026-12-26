import { describe, it, expect } from "vitest";
import { pickDeliveryTier, quoteDelivery } from "../modules/shipping/lib/pricing.js";

// El motor es puro: recibe config + escalones ya cargados y decide. Corre sin
// base, igual que modules/orders/lib/state.js.

const ORIGIN = { deliveryOriginLat: -34.6083, deliveryOriginLng: -58.3712 };
const TIERS = [
  { maxKm: 5, price: 1500 },
  { maxKm: 10, price: 2500 },
];

function baseConfig(overrides = {}) {
  return {
    deliveryPricingEnabled: true,
    ...ORIGIN,
    deliveryDistanceFactor: 1,
    deliveryFreeFrom: null,
    ...overrides,
  };
}

describe("pickDeliveryTier", () => {
  it("elige el primer escalón (más barato) que alcanza la distancia", () => {
    expect(pickDeliveryTier(TIERS, 3)).toEqual({ maxKm: 5, price: 1500 });
    expect(pickDeliveryTier(TIERS, 7)).toEqual({ maxKm: 10, price: 2500 });
  });

  it("en el borde exacto (km === maxKm) el escalón alcanza", () => {
    expect(pickDeliveryTier(TIERS, 5)).toEqual({ maxKm: 5, price: 1500 });
  });

  it("más allá del último escalón → null", () => {
    expect(pickDeliveryTier(TIERS, 20)).toBeNull();
  });

  it("no depende del orden en que vengan los tiers", () => {
    const shuffled = [TIERS[1], TIERS[0]];
    expect(pickDeliveryTier(shuffled, 3)).toEqual({ maxKm: 5, price: 1500 });
  });
});

describe("quoteDelivery", () => {
  it("flag apagado → MANUAL, fee null, sin calcular nada", () => {
    const result = quoteDelivery({
      config: { deliveryPricingEnabled: false },
      tiers: [],
      lat: -34.6, lng: -58.4,
    });
    expect(result).toEqual({
      pricing: "MANUAL",
      distanceKm: null,
      effectiveKm: null,
      tier: null,
      fee: null,
      freeApplied: false,
      zone: null,
    });
  });

  it("flag prendido sin escalones → DELIVERY_PRICING_NOT_CONFIGURED", () => {
    expect(() =>
      quoteDelivery({ config: baseConfig(), tiers: [], lat: -34.61, lng: -58.37 })
    ).toThrowError(
      expect.objectContaining({ code: "DELIVERY_PRICING_NOT_CONFIGURED", statusCode: 409 })
    );
  });

  it("dirección cerca → el escalón barato", () => {
    // ~1.2km al sur del origen, dentro del primer escalón.
    const result = quoteDelivery({
      config: baseConfig(),
      tiers: TIERS,
      lat: -34.62,
      lng: -58.3712,
    });
    expect(result.pricing).toBe("TIERS");
    expect(result.tier).toEqual({ maxKm: 5, price: 1500 });
    expect(result.fee).toBe(1500);
    expect(result.freeApplied).toBe(false);
  });

  it("fuera del último escalón → OUT_OF_DELIVERY_RANGE con detalle y sugerencia PICKUP", () => {
    let error;
    try {
      quoteDelivery({ config: baseConfig(), tiers: TIERS, lat: -35.5, lng: -58.3712 });
    } catch (err) {
      error = err;
    }
    expect(error).toBeDefined();
    expect(error.code).toBe("OUT_OF_DELIVERY_RANGE");
    expect(error.statusCode).toBe(400);
    expect(error.details.suggest).toBe("PICKUP");
    expect(error.details.maxKm).toBe(10);
  });

  it("el factor de corrección se aplica ANTES de elegir el escalón", () => {
    // ~4.5km en línea recta: con factor 1 cae en el primer escalón (<=5); con
    // factor 1.3 la distancia corregida supera 5km y pasa al segundo.
    const lat = -34.6083 - 4.5 / 111; // ~1° de latitud ≈ 111km
    const conFactor1 = quoteDelivery({
      config: baseConfig({ deliveryDistanceFactor: 1 }),
      tiers: TIERS,
      lat,
      lng: -58.3712,
    });
    const conFactor13 = quoteDelivery({
      config: baseConfig({ deliveryDistanceFactor: 1.3 }),
      tiers: TIERS,
      lat,
      lng: -58.3712,
    });
    expect(conFactor1.tier.maxKm).toBe(5);
    expect(conFactor13.tier.maxKm).toBe(10);
    expect(conFactor13.effectiveKm).toBeGreaterThan(conFactor1.effectiveKm);
  });

  it("itemsTotal por encima de deliveryFreeFrom → fee 0, freeApplied true", () => {
    const result = quoteDelivery({
      config: baseConfig({ deliveryFreeFrom: 30000 }),
      tiers: TIERS,
      lat: -34.62,
      lng: -58.3712,
      itemsTotal: 35000,
    });
    expect(result.fee).toBe(0);
    expect(result.freeApplied).toBe(true);
    // El escalón elegido no cambia: freeFrom bonifica el PRECIO, no la zona.
    expect(result.tier).toEqual({ maxKm: 5, price: 1500 });
  });

  it("itemsTotal por debajo de deliveryFreeFrom → cobra el escalón normal", () => {
    const result = quoteDelivery({
      config: baseConfig({ deliveryFreeFrom: 30000 }),
      tiers: TIERS,
      lat: -34.62,
      lng: -58.3712,
      itemsTotal: 1000,
    });
    expect(result.fee).toBe(1500);
    expect(result.freeApplied).toBe(false);
  });

  it("itemsTotal null (pre-chequeo sin carrito todavía) no bonifica, pero tampoco explota", () => {
    const result = quoteDelivery({
      config: baseConfig({ deliveryFreeFrom: 30000 }),
      tiers: TIERS,
      lat: -34.62,
      lng: -58.3712,
      itemsTotal: null,
    });
    expect(result.fee).toBe(1500);
    expect(result.freeApplied).toBe(false);
  });
});
