import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { hashPassword } from "../shared/utils/password.js";
import { OrderModel } from "../modules/orders/orders.service.js";
import { seedTenants, seedTenantConfig, cookieFor, markReady } from "./helpers.js";

// «Mis envíos»: lo que el repartidor logueado ve y hace. Lo que más importa acá es
// el aislamiento: un cadete no ve ni toca lo de otro, ni lo de otro tenant, y
// tampoco se entera de que existe.

let acme;
let shopco;
let admin;
let adminCookie;
let variant;
let pau;
let cris;
let pauUser;
let crisUser;
let shopcoCourier;
let shopcoCourierUser;
let shopcoOrder;

const STOCK = 100;

async function cuentaDeRepartidor(tenantId, username) {
  return prisma.user.create({
    data: {
      tenantId,
      username,
      email: `${username}@envios.test`,
      password: await hashPassword("password123"),
      role: "COURIER",
      emailVerified: true,
    },
  });
}

const adminApi = (method, url, body) => {
  const req = request(app)[method](url).set("Cookie", adminCookie);
  return body === undefined ? req : req.send(body);
};

const como = (user) => (method, url, body) => {
  const req = request(app)[method](url).set("Cookie", cookieFor(user));
  return body === undefined ? req : req.send(body);
};

let comoPau;
let comoCris;

async function crearOrden(overrides = {}) {
  const order = await OrderModel.create({
    tenantId: acme.id,
    userId: admin.id,
    items: [{ productId: variant.productId, variantId: variant.id, quantity: 1 }],
    origin: "ADMIN",
    fulfillmentMethod: "DELIVERY",
    addressText: "Mitre 412",
    paymentMethod: "CASH",
    contactName: "Cliente de mostrador",
    ...overrides,
  });
  return markReady(order);
}

/** Asignada por el panel: queda en la vuelta «por salir» del cadete. */
async function asignada(courier = pau, overrides = {}) {
  const order = await crearOrden(overrides);
  const res = await adminApi("post", `/orders/${order.id}/dispatch`, { courierId: courier.id });
  return { order, runId: res.body.order.deliveryRun.id };
}

/** Ya en la calle: la vuelta salió desde el panel. */
async function enCamino(courier = pau, overrides = {}) {
  const { order, runId } = await asignada(courier, overrides);
  await adminApi("post", `/delivery-runs/${runId}/depart`);
  return order;
}

const stockActual = async () =>
  (await prisma.productVariant.findUnique({ where: { id: variant.id } })).stock;

async function limpiar() {
  await prisma.order.deleteMany({ where: { tenantId: acme.id } });
  await prisma.courierSettlement.deleteMany({ where: { tenantId: acme.id } });
  await prisma.deliveryRun.deleteMany({ where: { tenantId: acme.id } });
  await prisma.productVariant.update({ where: { id: variant.id }, data: { stock: STOCK } });
}

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  await seedTenantConfig(acme.id);
  await seedTenantConfig(shopco.id, { storeName: "ShopCo" });

  admin = acme.users.find((u) => u.role === "ADMIN");
  adminCookie = cookieFor(admin);
  variant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });

  pauUser = await cuentaDeRepartidor(acme.id, "pau_envios");
  crisUser = await cuentaDeRepartidor(acme.id, "cris_envios");
  pau = await prisma.courier.create({
    data: { tenantId: acme.id, name: "Pau", phone: "5492644111111", userId: pauUser.id },
  });
  cris = await prisma.courier.create({
    data: { tenantId: acme.id, name: "Cris", phone: "5492644222222", userId: crisUser.id },
  });
  comoPau = como(pauUser);
  comoCris = como(crisUser);

  // Un cadete de ShopCo con un pedido propio ya en la calle.
  shopcoCourierUser = await cuentaDeRepartidor(shopco.id, "ana_envios");
  shopcoCourier = await prisma.courier.create({
    data: { tenantId: shopco.id, name: "Ana", phone: "5492644333333", userId: shopcoCourierUser.id },
  });
  const shopcoAdmin = shopco.users.find((u) => u.role === "ADMIN");
  const shopcoVariant = await prisma.productVariant.findFirst({ where: { tenantId: shopco.id } });
  shopcoOrder = await markReady(await OrderModel.create({
    tenantId: shopco.id,
    userId: shopcoAdmin.id,
    items: [{ productId: shopcoVariant.productId, variantId: shopcoVariant.id, quantity: 1 }],
    origin: "ADMIN",
    fulfillmentMethod: "DELIVERY",
    addressText: "San Martín 100",
    paymentMethod: "CASH",
    contactName: "Cliente ShopCo",
  }));
  const shopcoCookie = cookieFor(shopcoAdmin);
  const dispatched = await request(app)
    .post(`/orders/${shopcoOrder.id}/dispatch`)
    .set("Cookie", shopcoCookie)
    .send({ courierId: shopcoCourier.id });
  await request(app)
    .post(`/delivery-runs/${dispatched.body.order.deliveryRun.id}/depart`)
    .set("Cookie", shopcoCookie);
});

beforeEach(limpiar);

afterAll(async () => {
  await limpiar();
  await prisma.$disconnect();
});

describe("quién entra", () => {
  it("el panel no entra a «Mis envíos»: es del repartidor", async () => {
    const res = await adminApi("get", "/me/deliveries");
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
  });

  it("un repartidor sin ficha ligada recibe un error claro, no una lista vacía", async () => {
    const suelto = await cuentaDeRepartidor(acme.id, "sin_ficha");

    const res = await como(suelto)("get", "/me/deliveries");

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("COURIER_NOT_LINKED");
  });

  it("una cuenta desactivada deja de entrar en el momento", async () => {
    const baja = await cuentaDeRepartidor(acme.id, "baja_envios");
    await prisma.courier.create({
      data: { tenantId: acme.id, name: "Baja", phone: "5492644444444", userId: baja.id },
    });
    await prisma.user.update({ where: { id: baja.id }, data: { isActive: false } });

    const res = await como(baja)("get", "/me/deliveries");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("ACCOUNT_DISABLED");
  });
});

describe("GET /me/deliveries", () => {
  it("separa lo que está en camino, la vuelta por salir y lo entregado sin rendir", async () => {
    const primera = await enCamino(pau);
    const segunda = await enCamino(pau);
    const entregada = await enCamino(pau);
    await comoPau("post", `/me/deliveries/${entregada.id}/delivered`, { channel: "TRANSFER" });
    const { order: porSalir, runId } = await asignada(pau);

    const res = await comoPau("get", "/me/deliveries");

    expect(res.status).toBe(200);
    expect(res.body.courier).toEqual({ id: pau.id, name: "Pau" });
    expect(res.body.onTheWay.map((o) => o.id)).toEqual([primera.id, segunda.id]);
    expect(res.body.onTheWay[0]).toMatchObject({
      deliveryState: "IN_TRANSIT",
      addressText: "Mitre 412",
      collect: { CASH: primera.total, TRANSFER: 0 },
    });
    expect(res.body.onTheWay[0].mapsUrl).toContain("Mitre");
    expect(res.body.upcoming.run.id).toBe(runId);
    expect(res.body.upcoming.orders.map((o) => o.id)).toEqual([porSalir.id]);
    expect(res.body.delivered.orders.map((o) => o.id)).toEqual([entregada.id]);
    expect(res.body.delivered.total).toEqual({ CASH: 0, TRANSFER: entregada.total });
  });

  it("el total de lo entregado es el mismo que la rendición le va a pedir", async () => {
    const a = await enCamino(pau);
    const b = await enCamino(pau);
    await comoPau("post", `/me/deliveries/${a.id}/delivered`);
    await comoPau("post", `/me/deliveries/${b.id}/delivered`, { channel: "TRANSFER" });

    const mio = await comoPau("get", "/me/deliveries");
    const rendicion = await adminApi("get", `/couriers/${pau.id}/settlement`);

    expect(mio.body.delivered.total).toEqual({
      CASH: rendicion.body.expectedCash,
      TRANSFER: rendicion.body.transferTotal,
    });
  });

  it("lo del otro cadete y lo del otro tenant no aparece", async () => {
    const dePau = await enCamino(pau);
    const deCris = await enCamino(cris);

    const pauVe = await comoPau("get", "/me/deliveries");
    const crisVe = await comoCris("get", "/me/deliveries");

    const idsDe = (body) => [
      ...body.onTheWay,
      ...(body.upcoming?.orders ?? []),
      ...body.delivered.orders,
    ].map((o) => o.id);

    expect(idsDe(pauVe.body)).toEqual([dePau.id]);
    expect(idsDe(crisVe.body)).toEqual([deCris.id]);
    expect(idsDe(pauVe.body)).not.toContain(shopcoOrder.id);
  });

  it("lo rendido ya no está", async () => {
    const order = await enCamino(pau);
    await comoPau("post", `/me/deliveries/${order.id}/delivered`);
    await adminApi("post", `/couriers/${pau.id}/settlements`, {
      orderIds: [order.id],
      receivedCash: order.total,
    });

    const res = await comoPau("get", "/me/deliveries");
    expect(res.body.delivered).toEqual({ orders: [], total: { CASH: 0, TRANSFER: 0 } });
  });
});

describe("salir con su vuelta", () => {
  it("sale la vuelta entera y pasa a En camino", async () => {
    const { order: a, runId } = await asignada(pau);
    const { order: b } = await asignada(pau);

    const res = await comoPau("post", `/me/runs/${runId}/depart`);

    expect(res.status).toBe(200);
    expect(res.body.run.departedAt).not.toBeNull();

    const mio = await comoPau("get", "/me/deliveries");
    expect(mio.body.onTheWay.map((o) => o.id)).toEqual([a.id, b.id]);
    expect(mio.body.upcoming).toBeNull();
  });

  it("la vuelta de otro cadete o de otro tenant no existe", async () => {
    const { runId } = await asignada(cris);
    const shopcoRun = await prisma.order.findUnique({
      where: { id: shopcoOrder.id },
      select: { deliveryRunId: true },
    });

    const ajena = await comoPau("post", `/me/runs/${runId}/depart`);
    const otroTenant = await comoPau("post", `/me/runs/${shopcoRun.deliveryRunId}/depart`);

    for (const res of [ajena, otroTenant]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("RUN_NOT_FOUND");
    }
    const run = await prisma.deliveryRun.findUnique({ where: { id: runId } });
    expect(run.departedAt).toBeNull();
  });
});

describe("en la puerta", () => {
  it("entregar queda marcado por el repartidor, sin usuario del panel, y baja el stock", async () => {
    const order = await enCamino(pau);

    const res = await comoPau("post", `/me/deliveries/${order.id}/delivered`, {
      channel: "TRANSFER",
    });

    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({
      deliveryState: "DELIVERED",
      collectedVia: "TRANSFER",
      collect: { CASH: 0, TRANSFER: order.total },
    });

    const guardada = await prisma.order.findUnique({ where: { id: order.id } });
    expect(guardada).toMatchObject({
      deliveredBy: "COURIER",
      deliveredById: null,
    });
    expect(guardada.status).not.toBe("COMPLETED");
    expect(await stockActual()).toBe(STOCK - 1);

    const panel = await adminApi("get", `/orders/${order.id}`);
    expect(panel.body.order).toMatchObject({ deliveredBy: "COURIER", deliveredById: null });
  });

  it("lo que marcó el repartidor se rinde igual que lo que marcó el panel", async () => {
    const order = await enCamino(pau);
    await comoPau("post", `/me/deliveries/${order.id}/delivered`);

    const res = await adminApi("post", `/couriers/${pau.id}/settlements`, {
      orderIds: [order.id],
      receivedCash: order.total,
    });

    expect(res.status).toBe(201);
    expect(res.body.orders[0].status).toBe("COMPLETED");
  });

  it("no se entrega lo que no salió", async () => {
    const { order } = await asignada(pau);

    const res = await comoPau("post", `/me/deliveries/${order.id}/delivered`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_NOT_DEPARTED");
  });

  it("«No estaba» → reintentar al final → no estaba → dejar para la próxima", async () => {
    const { order, runId } = await asignada(pau);
    const { order: otra } = await asignada(pau);
    await comoPau("post", `/me/runs/${runId}/depart`);

    const fallo = await comoPau("post", `/me/deliveries/${order.id}/failed`, {
      reason: "No atiende",
    });
    expect(fallo.status).toBe(200);
    expect(fallo.body.order).toMatchObject({
      deliveryState: "FAILED_ATTEMPT",
      attemptFailedReason: "No atiende",
    });

    const reintento = await comoPau("post", `/me/deliveries/${order.id}/retry`);
    expect(reintento.body.order.deliveryState).toBe("RETRY");

    const mio = await comoPau("get", "/me/deliveries");
    expect(mio.body.onTheWay.map((o) => o.id)).toEqual([otra.id, order.id]);

    await comoPau("post", `/me/deliveries/${order.id}/failed`);
    const proxima = await comoPau("post", `/me/deliveries/${order.id}/postpone`);
    expect(proxima.status).toBe(200);
    expect(proxima.body.order).toMatchObject({
      deliveryState: "ASSIGNED",
      attemptFailedAt: null,
    });

    const despues = await comoPau("get", "/me/deliveries");
    expect(despues.body.upcoming.orders.map((o) => o.id)).toEqual([order.id]);
  });

  it("un pedido de otro cadete → 404 en todas las acciones, y no cambia nada", async () => {
    const deCris = await enCamino(cris);
    await comoCris("post", `/me/deliveries/${deCris.id}/failed`);

    const intentos = [
      ["delivered", {}],
      ["failed", {}],
      ["retry", undefined],
      ["postpone", undefined],
    ];

    for (const [accion, body] of intentos) {
      const res = await comoPau("post", `/me/deliveries/${deCris.id}/${accion}`, body);
      expect(res.status, accion).toBe(404);
      expect(res.body.error.code).toBe("ORDER_NOT_FOUND");
    }

    const guardada = await prisma.order.findUnique({ where: { id: deCris.id } });
    expect(guardada).toMatchObject({ deliveredAt: null, retryQueuedAt: null });
    expect(guardada.attemptFailedAt).not.toBeNull();
    expect(await stockActual()).toBe(STOCK);
  });

  it("un pedido de otro tenant → 404", async () => {
    const res = await comoPau("post", `/me/deliveries/${shopcoOrder.id}/delivered`);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("ORDER_NOT_FOUND");
    const guardada = await prisma.order.findUnique({ where: { id: shopcoOrder.id } });
    expect(guardada.deliveredAt).toBeNull();
  });

  it("si el panel se lo pasa a otro cadete, deja de ser suyo", async () => {
    const order = await enCamino(pau);
    await adminApi("post", `/orders/${order.id}/dispatch`, { courierId: cris.id });

    const res = await comoPau("post", `/me/deliveries/${order.id}/failed`);
    expect(res.status).toBe(404);
  });
});

describe("deshacer una entrega", () => {
  it("vuelve a En camino y no devuelve el stock", async () => {
    const order = await enCamino(pau);
    await comoPau("post", `/me/deliveries/${order.id}/delivered`, { channel: "TRANSFER" });

    const res = await comoPau("delete", `/me/deliveries/${order.id}/delivered`);

    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({
      deliveryState: "IN_TRANSIT",
      deliveredAt: null,
      collectedVia: null,
    });
    expect(await stockActual()).toBe(STOCK - 1);
  });

  it("lo que el admin ya rindió no se deshace", async () => {
    const order = await enCamino(pau);
    await comoPau("post", `/me/deliveries/${order.id}/delivered`);
    await adminApi("post", `/couriers/${pau.id}/settlements`, {
      orderIds: [order.id],
      receivedCash: order.total,
    });

    const res = await comoPau("delete", `/me/deliveries/${order.id}/delivered`);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_ALREADY_SETTLED");
    const guardada = await prisma.order.findUnique({ where: { id: order.id } });
    expect(guardada).toMatchObject({ status: "COMPLETED" });
    expect(guardada.deliveredAt).not.toBeNull();
  });

  it("la entrega de otro cadete → 404", async () => {
    const deCris = await enCamino(cris);
    await comoCris("post", `/me/deliveries/${deCris.id}/delivered`);

    const res = await comoPau("delete", `/me/deliveries/${deCris.id}/delivered`);

    expect(res.status).toBe(404);
    const guardada = await prisma.order.findUnique({ where: { id: deCris.id } });
    expect(guardada.deliveredAt).not.toBeNull();
  });
});

describe("lo que el repartidor NO puede hacer", () => {
  it("reasignar, corregir la ubicación y rendir quedan en el panel", async () => {
    const order = await enCamino(pau);
    await comoPau("post", `/me/deliveries/${order.id}/delivered`);

    const deshacerPanel = await comoPau("delete", `/orders/${order.id}/delivery/delivered`);
    const reasignar = await comoPau("post", `/orders/${order.id}/dispatch`, { courierId: cris.id });
    const ubicacion = await comoPau("patch", `/orders/${order.id}/location`, {
      addressMapsUrl: "https://maps.google.com/?q=-31.5,-68.5",
    });
    const rendir = await comoPau("post", `/couriers/${pau.id}/settlements`, {
      orderIds: [order.id],
      receivedCash: order.total,
    });
    const hojaDeRuta = await comoPau("get", `/couriers/${pau.id}/route`);

    for (const res of [deshacerPanel, reasignar, ubicacion, rendir, hojaDeRuta]) {
      expect(res.status).toBe(403);
    }

    const guardada = await prisma.order.findUnique({ where: { id: order.id } });
    expect(guardada.courierId).toBe(pau.id);
    expect(guardada.courierSettlementId).toBeNull();
    expect(guardada.deliveredAt).not.toBeNull();
  });
});
