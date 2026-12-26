import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { OrderModel } from "../modules/orders/orders.service.js";
import { CartModel } from "../modules/cart/cart.service.js";
import { pickDeliveryZone, quoteDelivery } from "../modules/shipping/lib/pricing.js";
import { ringCrossesItself } from "../shared/utils/geo.js";
import { seedTenants, seedTenantConfig, cookieFor, bearerFor } from "./helpers.js";

const LOCAL = { lat: -31.5372, lng: -68.5253 };
const EN_AMBAS = LOCAL;
const SOLO_GRANDE = { lat: -31.565, lng: -68.5253 };
const AFUERA = { lat: -31.7, lng: -68.5253 };

const cuadrado = (delta, { lat, lng } = LOCAL) => ({
  type: "Polygon",
  coordinates: [
    [
      [lng - delta, lat - delta],
      [lng + delta, lat - delta],
      [lng + delta, lat + delta],
      [lng - delta, lat + delta],
      [lng - delta, lat - delta],
    ],
  ],
});

const CHICA = { id: 2, name: "Cerca", polygon: cuadrado(0.01), price: 900 };
const GRANDE = { id: 1, name: "Capital", polygon: cuadrado(0.04), price: 1500 };

describe("cotizar por zonas (sin base)", () => {
  const config = { deliveryZonesEnabled: true, deliveryPricingEnabled: false, deliveryFreeFrom: null };
  const quote = (point, extra = {}) =>
    quoteDelivery({ config, tiers: [], zones: [GRANDE, CHICA], ...point, ...extra });

  it("superpuestas, manda la más chica, sin importar el orden", () => {
    expect(pickDeliveryZone([GRANDE, CHICA], EN_AMBAS).name).toBe("Cerca");
    expect(pickDeliveryZone([CHICA, GRANDE], EN_AMBAS).name).toBe("Cerca");
    expect(pickDeliveryZone([GRANDE, CHICA], SOLO_GRANDE).name).toBe("Capital");
  });

  it("precio fijo: no necesita origen ni escalones", () => {
    expect(quote(SOLO_GRANDE)).toMatchObject({
      pricing: "ZONE",
      fee: 1500,
      tier: null,
      zone: { id: 1, name: "Capital" },
    });
  });

  it("una zona a $0 es gratis, no «por distancia»", () => {
    expect(quote(EN_AMBAS, { zones: [{ ...CHICA, price: 0 }] })).toMatchObject({ fee: 0, freeApplied: false });
  });

  it("respeta el envío gratis desde", () => {
    const free = { ...config, deliveryFreeFrom: 10000 };
    expect(quote(SOLO_GRANDE, { config: free, itemsTotal: 10000 })).toMatchObject({ fee: 0, freeApplied: true });
    expect(quote(SOLO_GRANDE, { config: free, itemsTotal: 9999 })).toMatchObject({ fee: 1500 });
  });

  it("fuera de todas → OUT_OF_DELIVERY_RANGE con retiro sugerido", () => {
    expect(() => quote(AFUERA)).toThrowError(
      expect.objectContaining({
        code: "OUT_OF_DELIVERY_RANGE",
        details: expect.objectContaining({ suggest: "PICKUP" }),
      })
    );
  });

  it("sin precio cobra por escalones, y respeta el último", () => {
    const porKm = {
      config: {
        ...config,
        deliveryOriginLat: LOCAL.lat,
        deliveryOriginLng: LOCAL.lng,
        deliveryDistanceFactor: 1,
      },
      zones: [{ ...GRANDE, price: null }],
    };
    expect(quote(SOLO_GRANDE, { ...porKm, tiers: [{ maxKm: 5, price: 2000 }] })).toMatchObject({
      pricing: "ZONE",
      fee: 2000,
      zone: { name: "Capital" },
    });
    expect(() => quote(SOLO_GRANDE, { ...porKm, tiers: [{ maxKm: 1, price: 2000 }] })).toThrowError(
      expect.objectContaining({ code: "OUT_OF_DELIVERY_RANGE" })
    );
  });

  it("detecta el borde que se cruza y acepta una forma cóncava", () => {
    expect(ringCrossesItself([[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]])).toBe(true);
    expect(ringCrossesItself([[0, 0], [2, 0], [2, 2], [1, 1], [0, 2], [0, 0]])).toBe(false);
  });
});

describe("zonas por HTTP", () => {
  let acme;
  let shopco;
  let admin;
  let customer;
  let variant;

  const api = (method, url, body, user = admin) => {
    const req = request(app)[method](url).set("Cookie", cookieFor(user));
    return body === undefined ? req : req.send(body);
  };
  const crear = (body = {}) =>
    api("post", "/delivery/zones", { name: "Capital", polygon: cuadrado(0.04), price: 1500, ...body });
  const prender = (value = true) =>
    api("patch", `/tenant-config/${acme.id}`, { deliveryZonesEnabled: value });

  const cotizar = (point) =>
    request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", bearerFor(customer))
      .send(point);

  async function comprar(point) {
    await prisma.cartItem.deleteMany({ where: { cart: { tenantId: acme.id, userId: customer.id } } });
    await CartModel.add({
      tenantId: acme.id,
      userId: customer.id,
      productId: variant.productId,
      variantId: variant.id,
    });
    return request(app)
      .post("/store/orders")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", bearerFor(customer))
      .send({
        fulfillmentMethod: "DELIVERY",
        addressText: "Mitre 412",
        paymentMethod: "CASH",
        ...(point && { addressLat: point.lat, addressLng: point.lng }),
      });
  }

  const venderEnMostrador = (point) =>
    api("post", "/orders", {
      items: [{ productId: variant.productId, variantId: variant.id, quantity: 1 }],
      fulfillmentMethod: "DELIVERY",
      addressText: "Mitre 412",
      addressLat: point.lat,
      addressLng: point.lng,
      paymentMethod: "CASH",
      contactName: "Cliente",
    });

  beforeAll(async () => {
    ({ acme, shopco } = await seedTenants());
    await seedTenantConfig(shopco.id);
    admin = acme.users.find((u) => u.role === "ADMIN");
    customer = acme.users.find((u) => u.role === "CUSTOMER");
    variant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  });

  beforeEach(async () => {
    await prisma.deliveryZone.deleteMany();
    await prisma.deliveryTier.deleteMany({ where: { tenantId: acme.id } });
    await seedTenantConfig(acme.id, {
      deliveryZonesEnabled: false,
      deliveryPricingEnabled: false,
      deliveryOriginLat: null,
      deliveryOriginLng: null,
      deliveryFreeFrom: null,
    });
    await prisma.productVariant.update({ where: { id: variant.id }, data: { stock: 100 } });
  });

  afterAll(async () => {
    await prisma.deliveryZone.deleteMany();
    await prisma.$disconnect();
  });

  it("crear, listar, pausar y borrar", async () => {
    const creada = await crear();
    expect(creada.status, JSON.stringify(creada.body)).toBe(201);
    expect(creada.body.zone).toMatchObject({ name: "Capital", price: 1500, isActive: true });

    const { id } = creada.body.zone;
    const pausada = await api("patch", `/delivery/zones/${id}`, { isActive: false });
    expect(pausada.body.zone).toMatchObject({ name: "Capital", price: 1500, isActive: false });
    expect((await api("get", "/delivery/zones")).body).toHaveLength(1);

    expect((await api("delete", `/delivery/zones/${id}`)).status).toBe(200);
    expect((await api("get", "/delivery/zones")).body).toEqual([]);
  });

  it("acepta un límite con detalle, de más de 10 KB", async () => {
    const ring = Array.from({ length: 1500 }, (_, i) => {
      const angle = (i / 1500) * 2 * Math.PI;
      return [LOCAL.lng + 0.05 * Math.cos(angle), LOCAL.lat + 0.05 * Math.sin(angle)].map(
        (n) => Number(n.toFixed(6))
      );
    });
    const res = await crear({ polygon: { type: "Polygon", coordinates: [[...ring, ring[0]]] } });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });

  it("rechaza lo que no es una zona", async () => {
    const poly = (ring) => ({ polygon: { type: "Polygon", coordinates: [ring] } });
    const malas = [
      poly([[0, 0], [1, 1], [0, 0]]),
      poly([[0, 0], [1, 0], [1, 1], [0, 1]]),
      poly([[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]),
      poly([[0, 0], [1, 1], [2, 2], [0, 0]]),
      poly([[0, 0], [0, 95], [1, 95], [0, 0]]),
      { name: "  " },
      { price: -1 },
      { price: undefined },
      { tenantId: 999 },
    ];
    for (const mala of malas) {
      expect((await crear(mala)).status, JSON.stringify(mala)).toBe(400);
    }
    expect(await prisma.deliveryZone.count()).toBe(0);
  });

  it("solo con permiso de configuración, y cada comercio lo suyo", async () => {
    expect((await request(app).get("/delivery/zones")).status).toBe(401);
    const sinPermiso = await api("post", "/delivery/zones", { name: "X", polygon: cuadrado(0.04), price: 1 }, customer);
    expect(sinPermiso.status).toBe(401);

    const { id } = (await crear()).body.zone;
    const otro = shopco.users.find((u) => u.role === "ADMIN");
    expect((await api("get", "/delivery/zones", undefined, otro)).body).toEqual([]);
    expect((await api("patch", `/delivery/zones/${id}`, { price: 1 }, otro)).status).toBe(404);
    expect((await api("delete", `/delivery/zones/${id}`, undefined, otro)).status).toBe(404);
    expect(await prisma.deliveryZone.findUnique({ where: { id } })).toMatchObject({ price: 1500 });
  });

  it("prender sin zonas → 409; borrar la última lo apaga y la tienda lo ve", async () => {
    const vacio = await prender();
    expect(vacio.status).toBe(409);
    expect(vacio.body.error.code).toBe("DELIVERY_ZONES_REQUIRED");

    const { id } = (await crear()).body.zone;
    expect((await prender()).status).toBe(200);
    const enTienda = async () =>
      (await request(app).get("/store/config").set("X-Tenant-Slug", "acme")).body.deliveryZonesEnabled;
    expect(await enTienda()).toBe(true);

    const borrada = await api("delete", `/delivery/zones/${id}`);
    expect(borrada.body.deliveryZonesEnabled).toBe(false);
    expect(await enTienda()).toBe(false);
  });

  it("por distancia exige origen y escalones, y después no se pueden sacar", async () => {
    const sinNada = await crear({ price: null });
    expect(sinNada.status).toBe(409);
    expect(sinNada.body.error.code).toBe("DELIVERY_ZONE_NEEDS_TIERS");

    await seedTenantConfig(acme.id, { deliveryOriginLat: LOCAL.lat, deliveryOriginLng: LOCAL.lng });
    await prisma.deliveryTier.create({ data: { tenantId: acme.id, maxKm: 10, price: 2000 } });
    expect((await crear({ price: null })).status).toBe(201);

    const sinEscalones = await api("put", "/delivery/tiers", { tiers: [] });
    expect(sinEscalones.body.error.code).toBe("DELIVERY_TIERS_IN_USE");
    const sinOrigen = await api("patch", `/tenant-config/${acme.id}`, {
      deliveryOriginLat: null,
      deliveryOriginLng: null,
    });
    expect(sinOrigen.body.error.code).toBe("DELIVERY_ORIGIN_REQUIRED");
  });

  it("zonas dibujadas pero apagadas: todo sigue como hoy", async () => {
    await crear();
    expect((await cotizar(AFUERA)).body).toMatchObject({ pricing: "MANUAL", fee: null, zone: null });
    const pedido = await comprar(AFUERA);
    expect(pedido.status, JSON.stringify(pedido.body)).toBe(201);
    expect(pedido.body.order).toMatchObject({ deliveryFee: null, deliveryZoneName: null });
  });

  it("la tienda cobra la zona, la guarda en el pedido y corta afuera", async () => {
    const { id } = (await crear()).body.zone;
    await prender();

    expect((await cotizar(EN_AMBAS)).body).toMatchObject({ fee: 1500, zone: { name: "Capital" } });

    const pedido = await comprar(EN_AMBAS);
    expect(pedido.status, JSON.stringify(pedido.body)).toBe(201);
    expect(pedido.body.order).toMatchObject({ deliveryFee: 1500, deliveryZoneName: "Capital" });

    await api("patch", `/delivery/zones/${id}`, { name: "Centro", price: 3000 });
    const guardado = await prisma.order.findUnique({ where: { id: pedido.body.order.id } });
    expect(guardado).toMatchObject({ deliveryFee: 1500, deliveryZoneName: "Capital" });

    const lejos = await comprar(AFUERA);
    expect(lejos.status).toBe(400);
    expect(lejos.body.error.code).toBe("OUT_OF_DELIVERY_RANGE");

    const sinPin = await comprar(null);
    expect(sinPin.body.error.code).toBe("DELIVERY_COORDS_REQUIRED");
  });

  it("pausada no entrega, salvo donde la cubra otra", async () => {
    const chica = (await crear({ name: "Cerca", polygon: cuadrado(0.01), price: 900 })).body.zone;
    const grande = (await crear()).body.zone;
    await prender();
    expect((await cotizar(EN_AMBAS)).body.fee).toBe(900);

    await api("patch", `/delivery/zones/${chica.id}`, { isActive: false });
    expect((await cotizar(EN_AMBAS)).body.fee).toBe(1500);

    await api("patch", `/delivery/zones/${grande.id}`, { isActive: false });
    expect((await cotizar(EN_AMBAS)).body.error.code).toBe("OUT_OF_DELIVERY_RANGE");
  });

  it("en el mostrador, afuera avisa y no bloquea", async () => {
    await crear();
    await prender();

    const adentro = await venderEnMostrador(EN_AMBAS);
    expect(adentro.status, JSON.stringify(adentro.body)).toBe(201);
    expect(adentro.body.order).toMatchObject({
      deliveryFee: 1500,
      deliveryZoneName: "Capital",
      deliveryWarning: null,
    });

    const afuera = await venderEnMostrador(AFUERA);
    expect(afuera.status, JSON.stringify(afuera.body)).toBe(201);
    expect(afuera.body.order).toMatchObject({
      deliveryFee: null,
      deliveryZoneName: null,
      deliveryWarning: { code: "OUT_OF_DELIVERY_RANGE" },
    });
  });

  it("la revisión actualiza la zona al mover el pin, y respeta el precio cargado a mano", async () => {
    await crear();
    await crear({ name: "Sur", polygon: cuadrado(0.02, AFUERA), price: 2500 });
    await prender();
    const { id } = (await comprar(EN_AMBAS)).body.order;
    const revisar = (fulfillment) =>
      OrderModel.reviewOrder({ tenantId: acme.id, orderId: id, reviewedById: admin.id, fulfillment });

    expect(await revisar({ addressLat: AFUERA.lat, addressLng: AFUERA.lng })).toMatchObject({
      deliveryFee: 2500,
      deliveryZoneName: "Sur",
    });
    expect(
      await revisar({ addressLat: EN_AMBAS.lat, addressLng: EN_AMBAS.lng, deliveryFee: 100 })
    ).toMatchObject({ deliveryFee: 100, deliveryZoneName: "Capital" });
    expect(await revisar({ addressLat: -32, addressLng: -68 })).toMatchObject({
      deliveryFee: 100,
      deliveryZoneName: null,
      deliveryWarning: { code: "OUT_OF_DELIVERY_RANGE" },
    });
    expect(await revisar({ fulfillmentMethod: "PICKUP" })).toMatchObject({
      deliveryFee: null,
      deliveryZoneName: null,
    });
  });
});
