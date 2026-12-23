import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { OrderModel } from "../modules/orders/orders.service.js";
import { seedTenants, seedTenantConfig, cookieFor, markReady } from "./helpers.js";

let acme;
let shopco;
let acmeAdmin;
let acmeCustomer;
let acmeVariant;
let acmeProductId;

// El local, y tres puntos a distancias crecientes sobre la misma diagonal: lo
// único que importa acá es que el orden por cercanía sea inequívoco.
const ORIGEN = { lat: -31.5372, lng: -68.525 };
const CERCA = { lat: -31.538, lng: -68.526 };
const MEDIA = { lat: -31.555, lng: -68.54 };
const LEJOS = { lat: -31.62, lng: -68.61 };

let courierSeq = 0;

// Un repartidor por test: las órdenes se acumulan entre tests del archivo, y
// compartirlo haría que cada uno viera las entregas de los anteriores.
async function createCourier(overrides = {}) {
  courierSeq += 1;
  return prisma.courier.create({
    data: {
      tenantId: acme.id,
      name: `Repartidor ${courierSeq}`,
      phone: `54926440000${String(courierSeq).padStart(2, "0")}`,
      ...overrides,
    },
  });
}

async function createOrder(overrides = {}) {
  const order = await OrderModel.create({
    tenantId: acme.id,
    userId: acmeAdmin.id,
    items: [{ productId: acmeProductId, variantId: acmeVariant.id, quantity: 1 }],
    origin: "ADMIN",
    fulfillmentMethod: "DELIVERY",
    addressText: "Av. Siempre Viva 742",
    paymentMethod: "CASH",
    contactName: "Cliente de mostrador",
    ...overrides,
  });
  return markReady(order);
}

// Se despacha por Prisma y no por `POST /orders/:id/dispatch` a propósito: este
// archivo prueba la RUTA, y pasar por el endpoint arrastraría todos los guards
// de `assertCanProduce` (revisión, seña, transferencia confirmada) que ya tienen
// sus propios tests en orders-dispatch.test.js.
async function dispatchTo(orderId, courierId) {
  return prisma.order.update({
    where: { id: orderId },
    data: { courierId, dispatchedAt: new Date(), dispatchedById: acmeAdmin.id },
  });
}

function routeOf(courierId, query = "") {
  return request(app)
    .get(`/couriers/${courierId}/route${query}`)
    .set("Cookie", cookieFor(acmeAdmin));
}

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  // Solo el origen, sin prender el cobro por distancia: para ordenar paradas
  // alcanza con saber dónde está el local.
  await seedTenantConfig(acme.id, {
    deliveryOriginLat: ORIGEN.lat,
    deliveryOriginLng: ORIGEN.lng,
  });

  acmeVariant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  acmeProductId = acmeVariant.productId;
  acmeAdmin = acme.users.find((u) => u.role === "ADMIN");
  acmeCustomer = acme.users.find((u) => u.role === "CUSTOMER");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("GET /couriers/:id/route", () => {
  it("sin auth → 401", async () => {
    const courier = await createCourier();
    const res = await request(app).get(`/couriers/${courier.id}/route`);
    expect(res.status).toBe(401);
  });

  it("CUSTOMER logueado → 401: la hoja de ruta es de todo el tenant, no de quien pregunta", async () => {
    const courier = await createCourier();
    const entrega = await createOrder({ addressLat: CERCA.lat, addressLng: CERCA.lng });
    await dispatchTo(entrega.id, courier.id);

    const res = await request(app)
      .get(`/couriers/${courier.id}/route`)
      .set("Cookie", cookieFor(acmeCustomer));

    // `POST /login` no filtra por rol, así que un cliente registrado obtiene
    // una cookie válida. Sin `requirePermission` este endpoint le entregaría el
    // domicilio, el teléfono y cuánto se le cobra a TODOS los clientes del
    // negocio: la misma razón por la que `GET /orders/all` exige staff.
    expect(res.status).toBe(401);
  });

  it("repartidor de otro tenant → 404 COURIER_NOT_FOUND", async () => {
    const ajeno = await prisma.courier.create({
      data: { tenantId: shopco.id, name: "De shopco", phone: "5492644777777" },
    });

    const res = await routeOf(ajeno.id);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("COURIER_NOT_FOUND");
  });

  it("repartidor sin entregas → 200 con la lista vacía, no 404", async () => {
    const courier = await createCourier();
    const res = await routeOf(courier.id);

    expect(res.status).toBe(200);
    expect(res.body.stops).toEqual([]);
    expect(res.body.unlocated).toEqual([]);
    expect(res.body.route).toBeNull();
    // Sin entregas no hay mensaje que mandar: mejor sin botón que con uno que
    // dice "tenés 0 entregas".
    expect(res.body.whatsapp).toBeNull();
  });

  it("nearest ordena de más cerca a más lejos, y farthest es el inverso exacto", async () => {
    const courier = await createCourier();

    const lejos = await createOrder({ addressLat: LEJOS.lat, addressLng: LEJOS.lng });
    const cerca = await createOrder({ addressLat: CERCA.lat, addressLng: CERCA.lng });
    const media = await createOrder({ addressLat: MEDIA.lat, addressLng: MEDIA.lng });

    for (const o of [lejos, cerca, media]) await dispatchTo(o.id, courier.id);

    const asc = await routeOf(courier.id, "?order=nearest");
    expect(asc.status).toBe(200);
    expect(asc.body.stops.map((s) => s.id)).toEqual([cerca.id, media.id, lejos.id]);

    const desc = await routeOf(courier.id, "?order=farthest");
    expect(desc.body.stops.map((s) => s.id)).toEqual([lejos.id, media.id, cerca.id]);
  });

  it("nearest es el default cuando no se pide orden", async () => {
    const courier = await createCourier();
    const lejos = await createOrder({ addressLat: LEJOS.lat, addressLng: LEJOS.lng });
    const cerca = await createOrder({ addressLat: CERCA.lat, addressLng: CERCA.lng });

    await dispatchTo(lejos.id, courier.id);
    await dispatchTo(cerca.id, courier.id);

    const res = await routeOf(courier.id);

    expect(res.body.order).toBe("nearest");
    expect(res.body.stops.map((s) => s.id)).toEqual([cerca.id, lejos.id]);
  });

  it("un order inválido en el query → 400", async () => {
    const courier = await createCourier();
    const res = await routeOf(courier.id, "?order=barato");
    expect(res.status).toBe(400);
  });

  it("la ruta arma el link de Maps con el local como origen y la última parada como destino", async () => {
    const courier = await createCourier();
    const cerca = await createOrder({ addressLat: CERCA.lat, addressLng: CERCA.lng });
    const lejos = await createOrder({ addressLat: LEJOS.lat, addressLng: LEJOS.lng });

    await dispatchTo(cerca.id, courier.id);
    await dispatchTo(lejos.id, courier.id);

    const res = await routeOf(courier.id, "?order=nearest");
    const params = new URL(res.body.route.url).searchParams;

    expect(params.get("origin")).toBe("-31.537200,-68.525000");
    expect(params.get("destination")).toBe("-31.620000,-68.610000");
    expect(res.body.route).toMatchObject({ included: 2, omitted: 0 });
  });

  it("una orden COMPLETED ya no está en la calle: no aparece en la ruta", async () => {
    const courier = await createCourier();
    const entregada = await createOrder({ addressLat: CERCA.lat, addressLng: CERCA.lng });
    const pendiente = await createOrder({ addressLat: MEDIA.lat, addressLng: MEDIA.lng });

    await dispatchTo(entregada.id, courier.id);
    await dispatchTo(pendiente.id, courier.id);
    // Directo por Prisma: `updateOrderStatus` invalida el cache de productos
    // (Redis), y a este test solo le interesa el filtro por estado.
    await prisma.order.update({ where: { id: entregada.id }, data: { status: "COMPLETED" } });

    const res = await routeOf(courier.id);

    expect(res.body.stops.map((s) => s.id)).toEqual([pendiente.id]);
  });

  it("una orden sin coordenadas cae en unlocated y no entra al link del viaje", async () => {
    const courier = await createCourier();
    const conCoords = await createOrder({ addressLat: CERCA.lat, addressLng: CERCA.lng });
    const sinCoords = await createOrder({ addressText: "Rivadavia 480, San Juan" });

    await dispatchTo(conCoords.id, courier.id);
    await dispatchTo(sinCoords.id, courier.id);

    const res = await routeOf(courier.id);

    expect(res.body.stops.map((s) => s.id)).toEqual([conCoords.id]);
    expect(res.body.unlocated.map((s) => s.id)).toEqual([sinCoords.id]);
    expect(res.body.route.included).toBe(1);

    // Igual le llega un link para buscarla por su dirección escrita.
    const [huerfana] = res.body.unlocated;
    expect(huerfana.mapsUrl).toContain("maps/search");
    expect(huerfana.mapsUrl).toContain(encodeURIComponent("Rivadavia 480, San Juan"));
  });

  it("el mensaje de WhatsApp lista todas las entregas y termina con la ruta", async () => {
    const courier = await createCourier({ phone: "5492644123456" });
    const uno = await createOrder({
      addressLat: CERCA.lat,
      addressLng: CERCA.lng,
      contactName: "Alejandro",
      addressText: "Entre Ríos 1531",
    });
    const dos = await createOrder({ addressLat: MEDIA.lat, addressLng: MEDIA.lng });

    await dispatchTo(uno.id, courier.id);
    await dispatchTo(dos.id, courier.id);

    const res = await routeOf(courier.id);
    const { message, url } = res.body.whatsapp;

    expect(url).toContain("5492644123456");
    expect(message).toContain(`Hola ${courier.name}, tenés 2 entregas.`);
    expect(message).toContain("1) Alejandro — Entre Ríos 1531");
    expect(message).toContain("Ruta completa: https://www.google.com/maps/dir/");
    // El mensaje de ruta NO lista productos: el largo de la URL es el recurso
    // escaso, y el repartidor no necesita saber qué hay en la bolsa.
    expect(message).not.toContain("•");
  });

  it("una sola entrega se dice en singular", async () => {
    const courier = await createCourier();
    const sola = await createOrder({ addressLat: CERCA.lat, addressLng: CERCA.lng });
    await dispatchTo(sola.id, courier.id);

    const res = await routeOf(courier.id);
    expect(res.body.whatsapp.message).toContain("tenés 1 entrega.");
  });
});

describe("GET /couriers/:id/route — cuánto cobrar en cada parada", () => {
  it("una orden CASH sin cobros: se cobra el total", async () => {
    const courier = await createCourier();
    const order = await createOrder({ addressLat: CERCA.lat, addressLng: CERCA.lng });
    await dispatchTo(order.id, courier.id);

    const res = await routeOf(courier.id);

    expect(res.body.stops[0].collect).toBe(order.total);
    expect(res.body.whatsapp.message).toContain("Cobrar");
  });

  it("una MIXED cobra SOLO la parte pactada en efectivo", async () => {
    const courier = await createCourier();
    const cash = 1000;
    const order = await createOrder({
      addressLat: CERCA.lat,
      addressLng: CERCA.lng,
      paymentMethod: "MIXED",
      cashAmount: cash,
      transferAmount: acmeVariant.price - cash,
    });
    await dispatchTo(order.id, courier.id);

    const res = await routeOf(courier.id);

    // El repartidor cobra los $1.000, no el total: el resto va por transferencia.
    expect(res.body.stops[0].collect).toBe(cash);
    expect(res.body.stops[0].total).toBe(acmeVariant.price);
  });

  it("una TRANSFER ya confirmada no tiene nada que cobrar", async () => {
    const courier = await createCourier();
    const order = await createOrder({
      addressLat: CERCA.lat,
      addressLng: CERCA.lng,
      paymentMethod: "TRANSFER",
    });
    await OrderModel.confirmTransfer({ tenantId: acme.id, orderId: order.id });
    await dispatchTo(order.id, courier.id);

    const res = await routeOf(courier.id);

    expect(res.body.stops[0].collect).toBe(0);
    expect(res.body.whatsapp.message).toContain("Ya está pagado");
  });
});
