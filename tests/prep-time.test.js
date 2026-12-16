/**
 * Tiempo de producción: la duración que se muestra al comprar, la fecha que se fija al
 * aceptar el pedido y cómo se corrige. La parte pura no toca la base.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, seedTenantConfig, cookieFor } from "./helpers.js";
import {
  estimateReady,
  estimatedReadyOf,
  resolvePrepTime,
} from "../shared/domain/prep-time.js";
import { expireStaleOrders } from "../modules/orders/use-cases/expire.js";

const days = (value) => ({ value, unit: "DAYS" });
const hours = (value) => ({ value, unit: "HOURS" });
const product = (time, type = "PRODUCTO") => ({
  type,
  prepTimeValue: time?.value ?? null,
  prepTimeUnit: time?.unit ?? null,
});
const line = (time) => ({ product: product(time) });

describe("resolvePrepTime", () => {
  it("gana el más largo, y el del producto le gana al general", () => {
    expect(resolvePrepTime([line(null), line(days(3))], hours(5))).toEqual(days(3));
    expect(resolvePrepTime([line(hours(1))], days(2))).toEqual(hours(1));
  });

  it("si a una línea le falta el dato no se promete nada", () => {
    expect(resolvePrepTime([line(days(1)), line(null)], null)).toBeNull();
    expect(resolvePrepTime([], days(1))).toBeNull();
  });

  it("cero es un dato: en el momento", () => {
    expect(resolvePrepTime([line(null)], days(0))).toEqual(days(0));
  });

  it("un combo tarda lo que su componente más lento", () => {
    const combo = (own, ...components) => ({
      product: product(own, "COMBO"),
      components: components.map((time) => product(time)),
    });
    expect(resolvePrepTime([combo(null, hours(2), null)], days(1))).toEqual(days(1));
    expect(resolvePrepTime([combo(hours(1), null)], days(1))).toEqual(hours(1));
    expect(resolvePrepTime([combo(hours(1), days(4))], days(1))).toEqual(days(4));
    expect(resolvePrepTime([combo(null, hours(2), null)], null)).toBeNull();
  });

  it("un servicio no cuenta: ya tiene turno", () => {
    const service = { product: product(null, "SERVICIO") };
    expect(resolvePrepTime([service, line(hours(2))], null)).toEqual(hours(2));
    expect(resolvePrepTime([service], days(1))).toBeNull();
  });
});

describe("estimateReady", () => {
  // Jueves 17 de diciembre de 2026, 10:02.
  const now = new Date(2026, 11, 17, 10, 2);
  const weekdays = [1, 2, 3, 4, 5];

  it("en horas lleva hora, redondeada para arriba", () => {
    expect(estimateReady(hours(2), { now })).toEqual({ date: "2026-12-17", time: "12:05" });
  });

  it("en días es solo el día y saltea los que no se trabaja", () => {
    expect(estimateReady(days(2), { now })).toEqual({ date: "2026-12-19", time: null });
    expect(estimateReady(days(2), { now, workDays: weekdays })).toEqual({
      date: "2026-12-21",
      time: null,
    });
  });

  it("unas horas que caen en un día cerrado pasan al siguiente abierto", () => {
    const fridayNight = new Date(2026, 11, 18, 22, 0);
    expect(estimateReady(hours(4), { now: fridayNight, workDays: weekdays })).toEqual({
      date: "2026-12-21",
      time: "02:00",
    });
    const saturday = new Date(2026, 11, 19, 10, 0);
    expect(estimateReady(hours(1), { now: saturday, workDays: weekdays })).toEqual({
      date: "2026-12-19",
      time: "11:00",
    });
  });

  it("cero es hoy, y sin dato no hay fecha", () => {
    expect(estimateReady(days(0), { now })).toEqual({ date: "2026-12-17", time: null });
    expect(estimateReady(null, { now })).toBeNull();
  });

  it("marca el atraso solo mientras se prepara", () => {
    const order = (status, time) => ({
      status,
      estimatedReadyDate: new Date("2026-12-17T00:00:00.000Z"),
      estimatedReadyTime: time,
    });
    expect(estimatedReadyOf(order("PROCESSING", "10:00"), now).late).toBe(true);
    expect(estimatedReadyOf(order("PROCESSING", null), now).late).toBe(false);
    expect(estimatedReadyOf(order("READY", "10:00"), now).late).toBe(false);
  });
});

describe("el pedido", () => {
  let acme;
  let shopco;
  let cookie;
  let variant;

  beforeAll(async () => {
    ({ acme, shopco } = await seedTenants());
    await seedTenantConfig(acme.id);
    await seedTenantConfig(shopco.id, { storeName: "ShopCo" });
    cookie = cookieFor(acme.users.find((u) => u.role === "ADMIN"));
    variant = await prisma.productVariant.findFirst({
      where: { tenantId: acme.id, product: { type: "PRODUCTO" } },
    });
    await prisma.productVariant.update({ where: { id: variant.id }, data: { stock: 500 } });
  });

  beforeEach(async () => {
    expect((await patchConfig({ prepTimeValue: 2, prepTimeUnit: "DAYS" })).status).toBe(200);
    expect((await patchProduct({ prepTimeValue: null, prepTimeUnit: null })).status).toBe(200);
  });

  afterAll(() => prisma.$disconnect());

  const admin = (method, url) => request(app)[method](url).set("Cookie", cookie);
  const patchConfig = (body) => admin("patch", `/tenant-config/${acme.id}`).send(body);
  const patchProduct = (body) => admin("patch", `/products/${variant.productId}`).send(body);

  async function checkout() {
    const agent = request.agent(app);
    const store = (method, url) => agent[method](url).set("X-Tenant-Slug", "acme");
    await store("post", `/store/cart/${variant.productId}`).send({ variantId: variant.id });
    const cart = await store("get", "/store/cart");
    const res = await store("post", "/store/orders").send({
      fulfillmentMethod: "PICKUP",
      paymentMethod: "CASH",
      contactName: "Juana Invitada",
      contactPhone: "264 412 3456",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const track = async () =>
      (await store("get", `/store/orders/track/${res.body.tracking.token}`)).body.order;
    return { cart: cart.body, id: res.body.order.id, track };
  }

  const rowOf = async (id) =>
    (await admin("get", "/orders/all?limit=100")).body.orders.find((o) => o.id === id);

  it("muestra la duración al comprar y fija la fecha recién al aceptar", async () => {
    const { cart, id, track } = await checkout();
    expect(cart.prepTime).toEqual(days(2));

    // Cambiar la config después no cambia lo que se le mostró a quien ya compró.
    await patchConfig({ prepTimeValue: 9, prepTimeUnit: "DAYS" });
    expect(await track()).toMatchObject({ prepTime: days(2), estimatedReady: null });

    const expected = estimateReady(days(2));
    expect((await rowOf(id)).suggestedReady).toEqual(expected);

    const res = await admin("patch", `/orders/${id}`).send({ status: "PROCESSING" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await track()).estimatedReady).toEqual({ ...expected, late: false });
    expect((await rowOf(id)).suggestedReady).toBeNull();
  });

  it("usa el tiempo del producto, y vaciarlo vuelve al general", async () => {
    await patchProduct({ prepTimeValue: 3, prepTimeUnit: "HOURS" });
    expect((await checkout()).cart.prepTime).toEqual(hours(3));

    await patchProduct({ prepTimeValue: null, prepTimeUnit: null });
    expect((await checkout()).cart.prepTime).toEqual(days(2));
  });

  it("acepta el tiempo en un multipart, que llega como texto", async () => {
    const res = await admin("patch", `/products/${variant.productId}`)
      .field("prepTimeValue", "4")
      .field("prepTimeUnit", "HOURS");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.product).toMatchObject({ prepTimeValue: 4, prepTimeUnit: "HOURS" });
  });

  it("quien acepta puede poner otra fecha, o ninguna", async () => {
    const chosen = await checkout();
    const ready = { date: "2099-01-05", time: "18:30" };
    await admin("patch", `/orders/${chosen.id}`).send({ status: "PROCESSING", estimatedReady: ready });
    expect((await chosen.track()).estimatedReady).toEqual({ ...ready, late: false });

    const none = await checkout();
    await admin("patch", `/orders/${none.id}`).send({ status: "PROCESSING", estimatedReady: null });
    expect((await none.track()).estimatedReady).toBeNull();
  });

  it("corrige la fecha mientras se prepara, sin tocar el historial", async () => {
    const { id, track } = await checkout();
    const url = `/orders/${id}/estimated-ready`;
    const body = { estimatedReady: { date: "2099-02-01" } };

    expect((await admin("patch", url).send(body)).status).toBe(409);

    await admin("patch", `/orders/${id}`).send({ status: "PROCESSING" });
    const before = await prisma.orderStatusHistory.count({ where: { orderId: id } });
    expect((await admin("patch", url).send(body)).status).toBe(200);
    expect((await track()).estimatedReady).toEqual({ date: "2099-02-01", time: null, late: false });
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id } })).toBe(before);

    const past = await admin("patch", url).send({ estimatedReady: { date: "2020-01-01" } });
    expect(past.status).toBe(400);
    expect(past.body.error.code).toBe("ESTIMATED_READY_IN_PAST");

    const stranger = cookieFor(shopco.users.find((u) => u.role === "ADMIN"));
    expect((await request(app).patch(url).set("Cookie", stranger).send(body)).status).toBe(404);
  });

  it("rechaza una fecha en otro estado, media duración y una semana sin días", async () => {
    const { id } = await checkout();
    const res = await admin("patch", `/orders/${id}`).send({
      status: "READY",
      estimatedReady: { date: "2099-01-05" },
    });
    expect(res.status).toBe(400);

    expect((await patchConfig({ prepTimeValue: 2 })).status).toBe(400);
    expect((await patchConfig({ prepTimeValue: 2, prepTimeUnit: null })).status).toBe(400);
    expect((await patchProduct({ prepTimeUnit: "DAYS" })).status).toBe(400);
    expect((await patchConfig({ workDays: [] })).status).toBe(400);
    expect((await patchConfig({ workDays: [7] })).status).toBe(400);
  });

  it("la tienda recibe el tiempo y los días de trabajo", async () => {
    await patchConfig({ workDays: [5, 1, 1] });
    const res = await request(app).get("/store/config").set("X-Tenant-Slug", "acme");
    expect(res.body.config ?? res.body).toMatchObject({
      prepTimeValue: 2,
      prepTimeUnit: "DAYS",
      workDays: [1, 5],
    });
    await patchConfig({ workDays: [0, 1, 2, 3, 4, 5, 6] });
  });

  it("un pedido con comprobante sin confirmar no vence", async () => {
    const { id } = await checkout();
    await prisma.order.update({
      where: { id },
      data: { createdAt: new Date(Date.now() - 30 * 60 * 60 * 1000) },
    });
    const receipt = await prisma.orderReceipt.create({
      data: {
        tenantId: acme.id,
        orderId: id,
        publicId: `test/${id}`,
        resourceType: "raw",
        deliveryType: "authenticated",
        mimeType: "application/pdf",
        bytes: 10,
        uploadedById: acme.users.find((u) => u.role === "ADMIN").id,
      },
    });
    expect((await expireStaleOrders()).expired).not.toContain(id);

    await prisma.orderReceipt.update({ where: { id: receipt.id }, data: { deletedAt: new Date() } });
    expect((await expireStaleOrders()).expired).toContain(id);
  });
});
