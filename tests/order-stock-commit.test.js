/**
 * El stock de una orden se compromete al pasar a producción (aceptarla), no al
 * entregarla, y vuelve si la orden se cancela después.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, seedTenantConfig, cookieFor } from "./helpers.js";

let shopco;
let admin;

beforeAll(async () => {
  ({ shopco } = await seedTenants());
  await seedTenantConfig(shopco.id, { storeName: "ShopCo" });
  admin = shopco.users.find((u) => u.role === "ADMIN");
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function variantWithStock(stock) {
  const variant = await prisma.productVariant.findFirst({
    where: { tenantId: shopco.id, product: { type: "PRODUCTO" } },
  });
  return prisma.productVariant.update({ where: { id: variant.id }, data: { stock } });
}

async function guestOrder(variant, quantity = 2) {
  const agent = request.agent(app);
  const cart = await agent
    .post(`/store/cart/${variant.productId}`)
    .set("X-Tenant-Slug", "shopco")
    .send({ variantId: variant.id });
  expect(cart.status, JSON.stringify(cart.body)).toBe(201);

  const qty = await agent
    .put(`/store/cart/${variant.productId}`)
    .set("X-Tenant-Slug", "shopco")
    .send({ variantId: variant.id, quantity });
  expect(qty.status, JSON.stringify(qty.body)).toBe(200);

  const res = await agent.post("/store/orders").set("X-Tenant-Slug", "shopco").send({
    fulfillmentMethod: "PICKUP",
    paymentMethod: "CASH",
    contactName: "Juana Invitada",
    contactPhone: "264 412 3456",
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.order.id;
}

const patchStatus = (orderId, status) =>
  request(app).patch(`/orders/${orderId}`).set("Cookie", cookieFor(admin)).send({ status });

const stockOf = async (variantId) =>
  (await prisma.productVariant.findUnique({ where: { id: variantId } })).stock;

describe("stock comprometido al aceptar", () => {
  it("una orden nueva no toca el stock; aceptarla lo baja y completarla no lo vuelve a bajar", async () => {
    const variant = await variantWithStock(10);
    const orderId = await guestOrder(variant, 2);
    expect(await stockOf(variant.id)).toBe(10);

    const accepted = await patchStatus(orderId, "PROCESSING");
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect(await stockOf(variant.id)).toBe(8);

    expect((await patchStatus(orderId, "READY")).status).toBe(200);
    expect((await patchStatus(orderId, "COMPLETED")).status).toBe(200);
    expect(await stockOf(variant.id)).toBe(8);
  });

  it("NEW → COMPLETED directo baja el stock una sola vez", async () => {
    const variant = await variantWithStock(10);
    const orderId = await guestOrder(variant, 3);

    expect((await patchStatus(orderId, "COMPLETED")).status).toBe(200);
    expect(await stockOf(variant.id)).toBe(7);
  });

  it("cancelar una orden aceptada devuelve el stock; cancelar una nueva no lo toca", async () => {
    const variant = await variantWithStock(10);
    const accepted = await guestOrder(variant, 2);
    const fresh = await guestOrder(variant, 1);

    expect((await patchStatus(accepted, "PROCESSING")).status).toBe(200);
    expect(await stockOf(variant.id)).toBe(8);

    expect((await patchStatus(accepted, "CANCELLED")).status).toBe(200);
    expect(await stockOf(variant.id)).toBe(10);
    const cancelled = await prisma.order.findUnique({ where: { id: accepted } });
    expect(cancelled.stockCommittedAt).toBeNull();

    expect((await patchStatus(fresh, "CANCELLED")).status).toBe(200);
    expect(await stockOf(variant.id)).toBe(10);
  });

  it("sin stock suficiente, aceptar rebota con 409 y la orden sigue en NEW", async () => {
    const variant = await variantWithStock(5);
    const orderId = await guestOrder(variant, 2);
    await prisma.productVariant.update({ where: { id: variant.id }, data: { stock: 1 } });

    const res = await patchStatus(orderId, "PROCESSING");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("INSUFFICIENT_STOCK");

    const order = await prisma.order.findUnique({ where: { id: orderId } });
    expect(order.status).toBe("NEW");
    expect(order.reviewedById).toBeNull();
    expect(await stockOf(variant.id)).toBe(1);
  });
});
