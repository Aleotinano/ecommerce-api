import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { OrderModel } from "../modules/orders/orders.service.js";
import { CashRegisterModel } from "../modules/_frozen/cash-register/index.js";
import { seedTenants, seedTenantConfig, cookieFor, markReady } from "./helpers.js";

// El despacho por vueltas de punta a punta, por HTTP: asignar, salir, lo que pasa
// en la puerta y la rendición. Lo que se prueba acá es lo que el mockup pide que
// el admin pueda hacer SIN el link del cadete.

let acme;
let shopco;
let admin;
let adminCookie;
let variant;
let pau;
let cris;

const STOCK = 100;

function api(method, url, body) {
  const req = request(app)[method](url).set("Cookie", adminCookie);
  return body === undefined ? req : req.send(body);
}

// Orden de mostrador DELIVERY lista para producir: ADMIN nace revisada y CASH no
// exige confirmar transferencia.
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

const asignar = (orderId, courierId) =>
  api("post", `/orders/${orderId}/dispatch`, { courierId });

const salir = (runId) => api("post", `/delivery-runs/${runId}/depart`);

const entregar = (orderId, body = {}) =>
  api("post", `/orders/${orderId}/delivery/delivered`, body);

/** Una orden de Pau ya en la calle. */
async function enCamino(courier = pau, overrides = {}) {
  const order = await crearOrden(overrides);
  const res = await asignar(order.id, courier.id);
  await salir(res.body.order.deliveryRun.id);
  return order;
}

const stockActual = async () =>
  (await prisma.productVariant.findUnique({ where: { id: variant.id } })).stock;

async function setCaja(cashRegisterEnabled) {
  await prisma.tenantConfig.update({ where: { tenantId: acme.id }, data: { cashRegisterEnabled } });
}

async function resetCaja() {
  await prisma.cashMovement.deleteMany({ where: { tenantId: acme.id } });
  await prisma.cashRegisterSession.deleteMany({ where: { tenantId: acme.id } });
}

async function limpiar() {
  await prisma.order.deleteMany({ where: { tenantId: acme.id } });
  await prisma.courierSettlement.deleteMany({ where: { tenantId: acme.id } });
  await prisma.deliveryRun.deleteMany({ where: { tenantId: acme.id } });
  await resetCaja();
  await setCaja(false);
  await prisma.productVariant.update({ where: { id: variant.id }, data: { stock: STOCK } });
}

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  await seedTenantConfig(acme.id);
  await CashRegisterModel.ensureDefaultCategories({ tenantId: acme.id });

  admin = acme.users.find((u) => u.role === "ADMIN");
  adminCookie = cookieFor(admin);
  variant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });

  pau = await prisma.courier.create({
    data: { tenantId: acme.id, name: "Pau", phone: "5492644111111" },
  });
  cris = await prisma.courier.create({
    data: { tenantId: acme.id, name: "Cris", phone: "5492644222222" },
  });
});

beforeEach(limpiar);

afterAll(async () => {
  await limpiar();
  await prisma.$disconnect();
});

describe("asignar arma la vuelta «por salir»", () => {
  it("dos pedidos al mismo cadete van a la misma vuelta, en orden", async () => {
    const a = await crearOrden();
    const b = await crearOrden();

    const ra = await asignar(a.id, pau.id);
    const rb = await asignar(b.id, pau.id);

    expect(ra.status).toBe(200);
    expect(ra.body.order).toMatchObject({ deliveryState: "ASSIGNED", runPosition: 1 });
    expect(rb.body.order).toMatchObject({ deliveryState: "ASSIGNED", runPosition: 2 });
    expect(rb.body.order.deliveryRun.id).toBe(ra.body.order.deliveryRun.id);
    expect(ra.body.order.deliveryRun.departedAt).toBeNull();
  });

  it("«Marcar que salió» mueve la vuelta entera a En camino", async () => {
    const a = await crearOrden();
    const b = await crearOrden();
    const { body } = await asignar(a.id, pau.id);
    await asignar(b.id, pau.id);

    const res = await salir(body.order.deliveryRun.id);

    expect(res.status).toBe(200);
    expect(res.body.run.departedAt).not.toBeNull();

    const lista = await api("get", "/orders/all?fulfillmentMethod=DELIVERY&limit=50");
    const estados = lista.body.orders
      .filter((o) => [a.id, b.id].includes(o.id))
      .map((o) => o.deliveryState);
    expect(estados).toEqual(["IN_TRANSIT", "IN_TRANSIT"]);
  });

  it("asignarle a un cadete que ya está en la calle cae en su PRÓXIMA vuelta", async () => {
    const primera = await enCamino(pau);
    const nueva = await crearOrden();

    const res = await asignar(nueva.id, pau.id);
    const detalle = await api("get", `/orders/${primera.id}`);

    expect(res.body.order.deliveryState).toBe("ASSIGNED");
    expect(res.body.order.deliveryRun.id).not.toBe(detalle.body.order.deliveryRun.id);
  });

  it("una vuelta no sale dos veces", async () => {
    const order = await crearOrden();
    const { body } = await asignar(order.id, pau.id);
    await salir(body.order.deliveryRun.id);

    const res = await salir(body.order.deliveryRun.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("RUN_ALREADY_DEPARTED");
  });

  it("la vuelta de otro tenant no existe", async () => {
    const order = await crearOrden();
    const { body } = await asignar(order.id, pau.id);

    const shopcoAdmin = shopco.users.find((u) => u.role === "ADMIN");
    const res = await request(app)
      .post(`/delivery-runs/${body.order.deliveryRun.id}/depart`)
      .set("Cookie", cookieFor(shopcoAdmin));

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("RUN_NOT_FOUND");
  });

  it("cambiar de repartidor en camino lo manda a «Por salir» del nuevo y borra el «no estaba»", async () => {
    const order = await enCamino(pau);
    await api("post", `/orders/${order.id}/delivery/failed`, { reason: "No atiende" });

    const res = await asignar(order.id, cris.id);

    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({
      courier: { id: cris.id },
      deliveryState: "ASSIGNED",
      attemptFailedAt: null,
      attemptFailedReason: null,
    });
  });
});

describe("en la puerta", () => {
  it("no se entrega lo que no salió", async () => {
    const order = await crearOrden();
    await asignar(order.id, pau.id);

    const res = await entregar(order.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_NOT_DEPARTED");
  });

  it("«No estaba» → reintentar al final → otra vez no estaba", async () => {
    const order = await enCamino(pau);
    const otra = await crearOrden();
    await asignar(otra.id, pau.id);

    const fallo = await api("post", `/orders/${order.id}/delivery/failed`, { reason: "No atiende" });
    expect(fallo.status).toBe(200);
    expect(fallo.body.order).toMatchObject({
      deliveryState: "FAILED_ATTEMPT",
      attemptFailedReason: "No atiende",
    });

    const retry = await api("post", `/orders/${order.id}/delivery/retry`);
    expect(retry.body.order.deliveryState).toBe("RETRY");
    expect(retry.body.order.runPosition).toBe(2);

    const deNuevo = await api("post", `/orders/${order.id}/delivery/failed`);
    expect(deNuevo.body.order.deliveryState).toBe("FAILED_ATTEMPT");
  });

  it("«No estaba» corre el reloj de «Sin novedades» de la vuelta", async () => {
    const order = await enCamino(pau);
    const antes = (await api("get", `/orders/${order.id}`)).body.order.deliveryRun.lastEventAt;

    const res = await api("post", `/orders/${order.id}/delivery/failed`);

    expect(new Date(res.body.order.deliveryRun.lastEventAt).getTime()).toBeGreaterThanOrEqual(
      new Date(antes).getTime(),
    );
  });

  it("«Dejar para la próxima» lo devuelve a «Por salir» del mismo cadete", async () => {
    const order = await enCamino(pau);
    const salida = (await api("get", `/orders/${order.id}`)).body.order.deliveryRun.id;
    await api("post", `/orders/${order.id}/delivery/failed`);

    const res = await api("post", `/orders/${order.id}/delivery/postpone`);

    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({
      courier: { id: pau.id },
      deliveryState: "ASSIGNED",
      attemptFailedAt: null,
    });
    expect(res.body.order.deliveryRun.id).not.toBe(salida);
  });

  it("reintentar sin un «no estaba» → 409", async () => {
    const order = await enCamino(pau);
    const res = await api("post", `/orders/${order.id}/delivery/retry`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("DELIVERY_NOT_FAILED");
  });

  it("entregar sella, baja el stock UNA vez y NO completa ni cobra", async () => {
    const order = await enCamino(pau);

    const res = await entregar(order.id);

    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({
      deliveryState: "DELIVERED",
      deliveredBy: "STAFF",
      deliveredById: admin.id,
      collectedVia: "CASH",
      collect: { CASH: order.total, TRANSFER: 0 },
    });
    expect(res.body.order.status).not.toBe("COMPLETED");
    expect(await stockActual()).toBe(STOCK - 1);
    expect(await prisma.orderPayment.count({ where: { orderId: order.id } })).toBe(0);

    const doble = await entregar(order.id);
    expect(doble.status).toBe(409);
    expect(doble.body.error.code).toBe("ORDER_ALREADY_DELIVERED");
    expect(await stockActual()).toBe(STOCK - 1);
  });

  it("«¿Cómo pagó?» transferencia en una orden de efectivo: se guarda aparte de lo pactado", async () => {
    const order = await enCamino(pau);

    const res = await entregar(order.id, { channel: "TRANSFER" });

    expect(res.body.order).toMatchObject({
      paymentMethod: "CASH",
      collectedVia: "TRANSFER",
      collect: { CASH: 0, TRANSFER: order.total },
    });
  });

  it("«Deshacer» no devuelve el stock de un pedido preparado; cancelarlo, sí", async () => {
    const nueva = await crearOrden();
    await prisma.order.update({ where: { id: nueva.id }, data: { status: "NEW" } });
    expect((await api("patch", `/orders/${nueva.id}`, { status: "PROCESSING" })).status).toBe(200);
    expect(await stockActual()).toBe(STOCK - 1);

    const { body } = await asignar(nueva.id, pau.id);
    await salir(body.order.deliveryRun.id);
    expect((await entregar(nueva.id)).status).toBe(200);
    expect(await stockActual()).toBe(STOCK - 1);

    const deshecha = await api("delete", `/orders/${nueva.id}/delivery/delivered`);
    expect(deshecha.status).toBe(200);
    expect(await stockActual()).toBe(STOCK - 1);

    expect((await entregar(nueva.id)).status).toBe(200);
    expect(await stockActual()).toBe(STOCK - 1);

    await api("delete", `/orders/${nueva.id}/delivery/delivered`);
    expect((await api("patch", `/orders/${nueva.id}`, { status: "CANCELLED" })).status).toBe(200);
    expect(await stockActual()).toBe(STOCK);
  });

  it("«Deshacer» vuelve a En camino", async () => {
    const order = await enCamino(pau);
    await entregar(order.id);

    const res = await api("delete", `/orders/${order.id}/delivery/delivered`);

    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({
      deliveryState: "IN_TRANSIT",
      deliveredAt: null,
      collectedVia: null,
    });
    expect(await stockActual()).toBe(STOCK - 1);
  });

  it("una orden en reparto no se completa a mano: va por la rendición", async () => {
    const order = await enCamino(pau);
    await entregar(order.id);

    const res = await api("patch", `/orders/${order.id}`, { status: "COMPLETED" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_IN_DELIVERY_RUN");
  });

  it("una entregada no se cancela sin deshacer la entrega", async () => {
    const order = await enCamino(pau);
    await entregar(order.id);

    const res = await api("patch", `/orders/${order.id}`, { status: "CANCELLED" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_ALREADY_DELIVERED");
  });

  it("lo entregado sale de la hoja de ruta del cadete", async () => {
    const entregada = await enCamino(pau);
    const pendiente = await crearOrden();
    await asignar(pendiente.id, pau.id);
    await entregar(entregada.id);

    const res = await api("get", `/couriers/${pau.id}/route`);
    const ids = [...res.body.stops, ...res.body.unlocated].map((stop) => stop.id);

    expect(ids).toEqual([pendiente.id]);
  });

  it("las acciones de reparto sobre una orden de otro tenant → 404", async () => {
    const order = await enCamino(pau);
    const shopcoAdmin = shopco.users.find((u) => u.role === "ADMIN");

    const res = await request(app)
      .post(`/orders/${order.id}/delivery/delivered`)
      .set("Cookie", cookieFor(shopcoAdmin))
      .send({});

    expect(res.status).toBe(404);
    expect((await prisma.order.findUnique({ where: { id: order.id } })).deliveredAt).toBeNull();
  });
});

describe("actualizar ubicación", () => {
  it("un link largo trae las coordenadas", async () => {
    const order = await crearOrden();

    const res = await api("patch", `/orders/${order.id}/location`, {
      addressMapsUrl: "https://www.google.com/maps/place/Mitre+412/@-31.5375,-68.5364,17z",
    });

    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ addressLat: -31.5375, addressLng: -68.5364 });
  });

  it("un link corto se guarda, y las coordenadas viejas se borran", async () => {
    const order = await crearOrden({ addressLat: -31.5, addressLng: -68.5 });

    const res = await api("patch", `/orders/${order.id}/location`, {
      addressMapsUrl: "https://maps.app.goo.gl/AbCdEf123",
    });

    expect(res.body.order).toMatchObject({
      addressMapsUrl: "https://maps.app.goo.gl/AbCdEf123",
      addressLat: null,
      addressLng: null,
    });
  });

  it("un link que no es de Maps → 400", async () => {
    const order = await crearOrden();
    const res = await api("patch", `/orders/${order.id}/location`, {
      addressMapsUrl: "https://example.com/casa",
    });
    expect(res.status).toBe(400);
  });
});

describe("rendición", () => {
  /** Dos entregas de Pau: una en efectivo y otra que el cliente pagó por transferencia. */
  async function dosEntregas() {
    const efectivo = await enCamino(pau);
    const transferencia = await crearOrden();
    await asignar(transferencia.id, pau.id);
    await entregar(efectivo.id);

    const run = (await api("get", `/orders/${transferencia.id}`)).body.order.deliveryRun.id;
    await salir(run);
    await entregar(transferencia.id, { channel: "TRANSFER" });

    return { efectivo, transferencia };
  }

  const rendir = (body) => api("post", `/couriers/${pau.id}/settlements`, body);

  it("el paso de la rendición muestra el efectivo esperado y las transferencias", async () => {
    const { efectivo, transferencia } = await dosEntregas();

    const res = await api("get", `/couriers/${pau.id}/settlement`);

    expect(res.status).toBe(200);
    expect(res.body.expectedCash).toBe(efectivo.total);
    expect(res.body.transferTotal).toBe(transferencia.total);
    expect(res.body.orders.map((o) => o.id)).toEqual([efectivo.id, transferencia.id]);
  });

  it("con la caja apagada solo cierra: completa, cobra en el libro y confirma la transferencia", async () => {
    const { efectivo, transferencia } = await dosEntregas();

    const res = await rendir({
      orderIds: [efectivo.id, transferencia.id],
      receivedCash: efectivo.total,
    });

    expect(res.status).toBe(201);
    expect(res.body.settlement).toMatchObject({
      expectedCash: efectivo.total,
      transferTotal: transferencia.total,
      difference: 0,
      cashSessionId: null,
    });

    const [a, b] = await Promise.all(
      [efectivo, transferencia].map((o) =>
        prisma.order.findUnique({ where: { id: o.id }, include: { payments: true } }),
      ),
    );
    expect(a).toMatchObject({ status: "COMPLETED", paymentStatus: "PAID_IN_FULL" });
    expect(a.payments.map((p) => p.channel)).toEqual(["CASH"]);
    expect(b.payments.map((p) => p.channel)).toEqual(["TRANSFER"]);
    expect(b.transferConfirmedAt).not.toBeNull();

    // El stock bajó al entregar: rendir no lo baja de nuevo.
    expect(await stockActual()).toBe(STOCK - 2);
    expect(await prisma.cashMovement.count({ where: { tenantId: acme.id } })).toBe(0);
  });

  it("con la caja prendida y sin turno no escribe nada", async () => {
    const { efectivo, transferencia } = await dosEntregas();
    await setCaja(true);

    const res = await rendir({
      orderIds: [efectivo.id, transferencia.id],
      receivedCash: efectivo.total,
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CASH_SESSION_NOT_OPEN");
    expect(await prisma.courierSettlement.count({ where: { tenantId: acme.id } })).toBe(0);
    expect(await prisma.orderPayment.count({ where: { orderId: efectivo.id } })).toBe(0);
    expect((await prisma.order.findUnique({ where: { id: efectivo.id } })).status).not.toBe(
      "COMPLETED",
    );
  });

  it("una diferencia sin nota → 400, y con nota queda como movimiento propio que cierra el arqueo", async () => {
    const { efectivo, transferencia } = await dosEntregas();
    await setCaja(true);
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 1000, openedById: admin.id });

    const recibido = efectivo.total - 500;
    const orderIds = [efectivo.id, transferencia.id];

    const sinNota = await rendir({ orderIds, receivedCash: recibido });
    expect(sinNota.status).toBe(400);
    expect(sinNota.body.error.code).toBe("SETTLEMENT_NOTE_REQUIRED");

    const res = await rendir({ orderIds, receivedCash: recibido, note: "Faltó el vuelto" });
    expect(res.status).toBe(201);
    expect(res.body.settlement.difference).toBe(-500);

    const diferencia = await prisma.cashMovement.findFirst({
      where: { courierSettlementId: res.body.settlement.id },
      include: { category: true },
    });
    expect(diferencia).toMatchObject({
      type: "EXPENSE",
      channel: "CASH",
      amount: 500,
      payee: "Pau",
      note: "Faltó el vuelto",
    });
    expect(diferencia.category.key).toBe("diferencia-rendicion");

    // El cajón espera lo que de verdad entró: apertura + lo que trajo Pau.
    const caja = await request(app).get("/cash-register/current").set("Cookie", adminCookie);
    expect(caja.body.session.totals.expectedCashAmount).toBe(1000 + recibido);
  });

  it("si las entregas cambiaron desde el paso → 409 y nada rendido", async () => {
    const { efectivo } = await dosEntregas();

    const res = await rendir({ orderIds: [efectivo.id], receivedCash: efectivo.total });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("SETTLEMENT_OUT_OF_DATE");
    expect(await prisma.courierSettlement.count({ where: { tenantId: acme.id } })).toBe(0);
  });

  it("sin entregas no hay nada que rendir", async () => {
    const res = await rendir({ orderIds: [1], receivedCash: 0 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NOTHING_TO_SETTLE");
  });

  it("lo rendido ya no se deshace", async () => {
    const order = await enCamino(pau);
    await entregar(order.id);
    await rendir({ orderIds: [order.id], receivedCash: order.total });

    const res = await api("delete", `/orders/${order.id}/delivery/delivered`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_ALREADY_SETTLED");
  });

  it("el cierre de caja avisa cuánto tiene cada cadete sin rendir", async () => {
    const { efectivo, transferencia } = await dosEntregas();
    await setCaja(true);
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: admin.id });

    const caja = await request(app).get("/cash-register/current").set("Cookie", adminCookie);

    expect(caja.body.session.ordersToClose.unsettledDeliveries).toEqual([
      {
        courierId: pau.id,
        name: "Pau",
        count: 2,
        cash: efectivo.total,
        transfer: transferencia.total,
      },
    ]);
  });
});
