import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { OrderModel } from "../modules/orders/orders.service.js";
import { CartModel } from "../modules/cart/cart.service.js";
import { seedTenants, seedTenantConfig, cookieFor, bearerFor } from "./helpers.js";

const LOCAL = { lat: -31.5372, lng: -68.5253 };
const AFUERA = { lat: -31.7, lng: -68.5253 };

// Cinco decimales es un metro. Con más de 16 dígitos, Prisma redondea lo que guarda.
const cuadrado = (delta, { lat, lng } = LOCAL) =>
  [
    [lng - delta, lat - delta],
    [lng + delta, lat - delta],
    [lng + delta, lat + delta],
    [lng - delta, lat + delta],
    [lng - delta, lat - delta],
  ].map((punto) => punto.map((n) => Number(n.toFixed(5))));
const poligono = (...anillos) => ({ type: "Polygon", coordinates: anillos });

const COBRO = {
  deliveryPricingEnabled: true,
  deliveryOriginLat: LOCAL.lat,
  deliveryOriginLng: LOCAL.lng,
  deliveryBasePrice: 1500,
};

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
  const crear = (body = {}, user) =>
    api(
      "post",
      "/delivery/zones",
      { name: "Capital", delivers: true, color: "BLUE", shape: poligono(cuadrado(0.04)), ...body },
      user
    );
  const crearSinEntrega = (body = {}) =>
    crear({ name: "Peligro", delivers: false, color: null, shape: poligono(cuadrado(0.01)), ...body });
  const configurar = (body) => api("patch", `/tenant-config/${acme.id}`, body);
  const prender = (extra = {}) => configurar({ ...COBRO, ...extra });

  const cotizar = (point) =>
    request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", bearerFor(customer))
      .send(point);
  const probar = (point) => api("post", "/delivery/quote", point);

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
    await seedTenantConfig(acme.id, {
      deliveryPricingEnabled: false,
      deliveryOriginLat: null,
      deliveryOriginLng: null,
      deliveryBasePrice: null,
      deliveryFarKm: null,
      deliveryFarExtra: null,
      deliveryMaxKm: null,
      deliveryFreeFrom: null,
    });
    await prisma.productVariant.update({ where: { id: variant.id }, data: { stock: 100 } });
  });

  afterAll(async () => {
    await prisma.deliveryZone.deleteMany();
    await prisma.$disconnect();
  });

  it("crear, listar, pausar y borrar", async () => {
    const creada = await crear({ departments: ["70028"] });
    expect(creada.status, JSON.stringify(creada.body)).toBe(201);
    expect(creada.body.zone).toEqual({
      id: expect.any(Number),
      name: "Capital",
      delivers: true,
      price: null,
      color: "BLUE",
      departments: ["70028"],
      shape: poligono(cuadrado(0.04)),
      isActive: true,
    });

    const { id } = creada.body.zone;
    const editada = await api("patch", `/delivery/zones/${id}`, { isActive: false, color: "GREEN" });
    expect(editada.body.zone).toMatchObject({ name: "Capital", color: "GREEN", isActive: false });
    expect((await api("get", "/delivery/zones")).body).toHaveLength(1);

    expect((await api("delete", `/delivery/zones/${id}`)).status).toBe(200);
    expect((await api("get", "/delivery/zones")).body).toEqual([]);
  });

  it("el comercio las ordena, y las nuevas van al final", async () => {
    const otro = shopco.users.find((u) => u.role === "ADMIN");
    const ajena = (await crear({}, otro)).body.zone.id;
    const alLado = (n) => poligono(cuadrado(0.04, { lat: LOCAL.lat, lng: LOCAL.lng + 0.1 * n }));
    const ids = [];
    for (const n of [0, 1, 2]) {
      ids.push((await crear({ name: `Zona ${n}`, shape: alLado(n) })).body.zone.id);
    }
    const [a, b, c] = ids;
    const orden = async () => (await api("get", "/delivery/zones")).body.map(({ id }) => id);
    const ordenar = (zoneIds, user) => api("put", "/delivery/zones/order", { zoneIds }, user);

    expect(await orden()).toEqual([a, b, c]);
    expect((await ordenar([c, a, b])).status).toBe(200);
    expect(await orden()).toEqual([c, a, b]);

    const d = (await crear({ name: "Zona 3", shape: alLado(3) })).body.zone.id;
    expect(await orden()).toEqual([c, a, b, d]);
    // Una lista vieja: la ajena y la que ya no existe se ignoran, y las que faltan van al final.
    expect((await ordenar([b, ajena, 999999])).status).toBe(200);
    expect(await orden()).toEqual([b, c, a, d]);

    expect((await ordenar([a, b, c, d], otro)).status).toBe(200);
    expect(await orden()).toEqual([b, c, a, d]);
    expect((await ordenar([a], customer)).status).toBe(401);
    for (const mala of [[], ["a"], undefined]) expect((await ordenar(mala)).status).toBe(400);
  });

  it("acepta varios pedazos con huecos y un límite con detalle, de más de 100 KB", async () => {
    const circulo = Array.from({ length: 3500 }, (_, i) => {
      const angle = (i / 3500) * 2 * Math.PI;
      return [LOCAL.lng + 0.05 * Math.cos(angle), LOCAL.lat + 0.05 * Math.sin(angle)];
    });
    const shape = {
      type: "MultiPolygon",
      coordinates: [
        [[...circulo, circulo[0]], cuadrado(0.01)],
        [cuadrado(0.02, { lat: LOCAL.lat, lng: LOCAL.lng + 0.2 })],
      ],
    };
    const res = await crear({ shape });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(201);
    expect(res.body.zone.shape.coordinates.map((pieza) => pieza.map((anillo) => anillo.length))).toEqual([
      [3501, 5],
      [5],
    ]);
  });

  it("rechaza lo que no es una zona", async () => {
    const forma = (ring) => ({ shape: poligono(ring) });
    const malas = [
      forma([]),
      forma([[0, 0], [1, 1], [0, 0]]),
      forma([[0, 0], [1, 0], [1, 1], [0, 1]]),
      forma([[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]),
      forma([[0, 0], [1, 1], [2, 2], [0, 0]]),
      forma([[0, 0], [0, 95], [1, 95], [0, 0]]),
      { shape: { type: "Point", coordinates: [0, 0] } },
      { shape: { type: "MultiPolygon", coordinates: [] } },
      { shape: undefined },
      { name: "  " },
      { color: null },
      { color: "red" },
      { delivers: undefined },
      { delivers: false },
      { departments: ["Capital"] },
      { price: -1 },
      { price: "1500" },
      { delivers: false, color: null, price: 1500 },
      { tenantId: 999 },
    ];
    for (const mala of malas) {
      expect((await crear(mala)).status, JSON.stringify(mala)).toBe(400);
    }
    expect(await prisma.deliveryZone.count()).toBe(0);
  });

  it("dos del mismo tipo no se pisan, ni pausadas; «no entregás» va encima", async () => {
    const { id } = (await crear()).body.zone;
    await api("patch", `/delivery/zones/${id}`, { isActive: false });

    const encima = await crear({ name: "Otra", shape: poligono(cuadrado(0.01)) });
    expect(encima.status).toBe(409);
    expect(encima.body.error).toMatchObject({
      code: "DELIVERY_ZONE_OVERLAP",
      details: { zone: { id, name: "Capital" } },
    });
    expect((await crearSinEntrega()).status).toBe(201);

    const alLado = { lat: LOCAL.lat, lng: LOCAL.lng + 0.08 };
    const vecina = await crear({ name: "Vecina", shape: poligono(cuadrado(0.04, alLado)) });
    expect(vecina.status, JSON.stringify(vecina.body)).toBe(201);

    const url = `/delivery/zones/${vecina.body.zone.id}`;
    expect((await api("patch", url, { shape: poligono(cuadrado(0.05, alLado)) })).status).toBe(409);
    expect((await api("patch", url, { shape: poligono(cuadrado(0.03, alLado)) })).status).toBe(200);
  });

  it("solo con permiso de configuración, y cada comercio lo suyo", async () => {
    expect((await request(app).get("/delivery/zones")).status).toBe(401);
    expect((await crear({}, customer)).status).toBe(401);

    const { id } = (await crear()).body.zone;
    const otro = shopco.users.find((u) => u.role === "ADMIN");
    expect((await api("get", "/delivery/zones", undefined, otro)).body).toEqual([]);
    expect((await api("patch", `/delivery/zones/${id}`, { name: "X" }, otro)).status).toBe(404);
    expect((await api("delete", `/delivery/zones/${id}`, undefined, otro)).status).toBe(404);
    expect(await prisma.deliveryZone.findUnique({ where: { id } })).toMatchObject({ name: "Capital" });
    // La forma del vecino no ocupa lugar en el mapa de este.
    expect((await crear({}, otro)).status).toBe(201);
  });

  it("prender pide local, precio y dónde entregás, y dice qué falta", async () => {
    const vacio = await configurar({ deliveryPricingEnabled: true });
    expect(vacio.status).toBe(409);
    expect(vacio.body.error).toMatchObject({
      code: "DELIVERY_NOT_READY",
      details: { missing: ["ORIGIN", "PRICE", "AREA"] },
    });
    expect((await prender()).body.error.details.missing).toEqual(["AREA"]);

    await crearSinEntrega();
    expect((await prender()).body.error.details.missing).toEqual(["AREA"]);
    expect((await prender({ deliveryMaxKm: 5 })).status).toBe(200);
  });

  it("se prende y se apaga solo con el interruptor, con lo demás ya guardado", async () => {
    await configurar({ ...COBRO, deliveryPricingEnabled: false, deliveryMaxKm: 5 });
    for (const deliveryPricingEnabled of [true, false, true]) {
      const res = await configurar({ deliveryPricingEnabled });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    expect((await configurar({ deliveryBasePrice: 2000 })).status).toBe(200);
    expect((await cotizar(LOCAL)).body.fee).toBe(2000);
  });

  it("prendido, no se puede borrar lo que hace falta para cobrar; apagándolo, sí", async () => {
    expect((await prender({ deliveryMaxKm: 5 })).status).toBe(200);
    const borrados = [
      [{ deliveryMaxKm: null }, "AREA"],
      [{ deliveryBasePrice: null }, "PRICE"],
      [{ deliveryOriginLat: null, deliveryOriginLng: null }, "ORIGIN"],
    ];
    for (const [body, falta] of borrados) {
      const res = await configurar(body);
      expect(res.status).toBe(409);
      expect(res.body.error.details.missing).toEqual([falta]);
    }
    expect((await configurar({ deliveryPricingEnabled: false, deliveryBasePrice: null })).status).toBe(200);
  });

  it("borrar la última de entrega apaga el cobro, salvo con distancia máxima", async () => {
    const enTienda = async () =>
      (await request(app).get("/store/config").set("X-Tenant-Slug", "acme")).body.deliveryPricingEnabled;

    let { id } = (await crear()).body.zone;
    await crearSinEntrega();
    await prender();
    expect(await enTienda()).toBe(true);
    expect((await api("delete", `/delivery/zones/${id}`)).body.deliveryPricingEnabled).toBe(false);
    expect(await enTienda()).toBe(false);

    ({ id } = (await crear()).body.zone);
    await prender({ deliveryMaxKm: 5 });
    expect((await api("delete", `/delivery/zones/${id}`)).body.deliveryPricingEnabled).toBe(true);
  });

  it("zonas dibujadas con el cobro apagado: la tienda sigue como hoy y el panel puede probar", async () => {
    await crear();
    await configurar({ ...COBRO, deliveryPricingEnabled: false });

    expect((await cotizar(AFUERA)).body).toMatchObject({ pricing: "MANUAL", fee: null, zone: null });
    const pedido = await comprar(AFUERA);
    expect(pedido.status, JSON.stringify(pedido.body)).toBe(201);
    expect(pedido.body.order).toMatchObject({ deliveryFee: null, deliveryZoneName: null });

    expect((await probar(LOCAL)).body).toMatchObject({ enabled: false, pricing: "FIXED", fee: 1500 });
  });

  it("el panel sabe por qué no se llega; la tienda, no", async () => {
    await crear();
    await crearSinEntrega();
    await prender();

    const enPanel = await probar(LOCAL);
    expect(enPanel.status).toBe(400);
    expect(enPanel.body.error.details).toMatchObject({
      suggest: "PICKUP",
      reason: "NO_DELIVERY_ZONE",
      zone: { name: "Peligro" },
    });
    expect((await cotizar(LOCAL)).body.error).toMatchObject({
      code: "OUT_OF_DELIVERY_RANGE",
      details: { suggest: "PICKUP" },
    });
    expect(JSON.stringify((await cotizar(LOCAL)).body)).not.toContain("Peligro");
    expect(JSON.stringify((await comprar(LOCAL)).body)).not.toContain("Peligro");
  });

  it("sin nada cargado, probar una dirección no rompe", async () => {
    expect((await probar(LOCAL)).body).toMatchObject({ enabled: false, pricing: "MANUAL", fee: null });
  });

  it("la tienda cobra, guarda la zona en el pedido y corta afuera", async () => {
    const { id } = (await crear({ price: 2000 })).body.zone;
    await prender();

    expect((await cotizar(LOCAL)).body).toMatchObject({
      pricing: "FIXED",
      fee: 2000,
      distanceKm: 0,
      zone: { name: "Capital" },
    });

    const pedido = await comprar(LOCAL);
    expect(pedido.status, JSON.stringify(pedido.body)).toBe(201);
    expect(pedido.body.order).toMatchObject({ deliveryFee: 2000, deliveryZoneName: "Capital" });

    await api("patch", `/delivery/zones/${id}`, { name: "Centro", price: 9000 });
    expect((await cotizar(LOCAL)).body.fee).toBe(9000);
    const guardado = await prisma.order.findUnique({ where: { id: pedido.body.order.id } });
    expect(guardado).toMatchObject({ deliveryFee: 2000, deliveryZoneName: "Capital" });

    const lejos = await comprar(AFUERA);
    expect(lejos.status).toBe(400);
    expect(lejos.body.error.code).toBe("OUT_OF_DELIVERY_RANGE");

    const sinPin = await comprar(null);
    expect(sinPin.body.error.code).toBe("DELIVERY_COORDS_REQUIRED");
  });

  it("al borrar el precio de la zona vuelve a valer el general", async () => {
    const { id } = (await crear({ price: 2000 })).body.zone;
    await prender();
    expect((await api("patch", `/delivery/zones/${id}`, { price: null })).status).toBe(200);
    expect((await cotizar(LOCAL)).body.fee).toBe(1500);
  });

  it("el extra por lejanía va con distancia y monto, o sin ninguno", async () => {
    const malos = [
      { deliveryFarKm: 8 },
      { deliveryFarExtra: 800 },
      { deliveryFarKm: 8, deliveryFarExtra: null },
      { deliveryFarKm: null, deliveryFarExtra: 800 },
      { deliveryFarKm: 0, deliveryFarExtra: 800 },
    ];
    for (const malo of malos) {
      expect((await configurar(malo)).status, JSON.stringify(malo)).toBe(400);
    }
    expect((await configurar({ deliveryFarKm: 8, deliveryFarExtra: 800 })).status).toBe(200);
    expect((await configurar({ deliveryFarKm: null, deliveryFarExtra: null })).status).toBe(200);
  });

  it("envío gratis en el pedido: 0, y no «a coordinar»", async () => {
    await crear();
    await prender({ deliveryFreeFrom: 1 });
    expect((await comprar(LOCAL)).body.order).toMatchObject({ deliveryFee: 0, deliveryZoneName: "Capital" });
  });

  it("pausada no entrega", async () => {
    const { id } = (await crear()).body.zone;
    await prender();
    await api("patch", `/delivery/zones/${id}`, { isActive: false });
    expect((await cotizar(LOCAL)).body.error.code).toBe("OUT_OF_DELIVERY_RANGE");
    expect((await probar(LOCAL)).body.error.details.reason).toBe("PAUSED_ZONE");
  });

  it("en el mostrador, afuera avisa con el motivo y no bloquea", async () => {
    await crear();
    await prender();

    const adentro = await venderEnMostrador(LOCAL);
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
      deliveryWarning: { code: "OUT_OF_DELIVERY_RANGE", details: { reason: "OUTSIDE_ZONES" } },
    });
  });

  it("la revisión recotiza al mover el pin, y respeta el precio cargado a mano", async () => {
    const SUR = { lat: LOCAL.lat - 0.09, lng: LOCAL.lng };
    await crear();
    await crear({ name: "Sur", color: "ORANGE", price: 2000, shape: poligono(cuadrado(0.04, SUR)) });
    await prender({ deliveryFarKm: 8, deliveryFarExtra: 500 });
    const { id } = (await comprar(LOCAL)).body.order;
    const revisar = (fulfillment) =>
      OrderModel.reviewOrder({ tenantId: acme.id, orderId: id, reviewedById: admin.id, fulfillment });

    // A 10 km: los 2000 de la zona más el extra.
    expect(await revisar({ addressLat: SUR.lat, addressLng: SUR.lng })).toMatchObject({
      deliveryFee: 2500,
      deliveryZoneName: "Sur",
    });
    expect(
      await revisar({ addressLat: LOCAL.lat, addressLng: LOCAL.lng, deliveryFee: 100 })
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

  it("los escalones viejos: la lista vacía mantiene vivo al panel publicado", async () => {
    const res = await api("get", "/delivery/tiers");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});
