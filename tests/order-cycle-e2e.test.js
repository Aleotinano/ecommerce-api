/**
 * El ciclo de una orden de la tienda de punta a punta, por HTTP y como lo recorre
 * el panel: el cliente confirma sin cuenta, la casa destraba la plata si hace
 * falta, y la orden avanza Preparar → Lista → Completada a mano.
 *
 * Los pasos sueltos tienen su propio test (order-acceptance, orders-no-auto-advance,
 * orders-deposit); este existe para que se rompa si las piezas dejan de encajar
 * entre sí — lo que ve el panel en `blockers` tiene que ser exactamente lo que
 * después rebota el PATCH.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, seedTenantConfig, cookieFor } from "./helpers.js";

let acme;
let shopco;
let acmeAdmin;
let shopcoAdmin;

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  await seedTenantConfig(acme.id, { depositEnabled: true, depositPercentage: 50 });
  await seedTenantConfig(shopco.id, { storeName: "ShopCo" });
  acmeAdmin = acme.users.find((u) => u.role === "ADMIN");
  shopcoAdmin = shopco.users.find((u) => u.role === "ADMIN");
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function guestCheckout(slug, tenantId, paymentMethod) {
  const variant = await prisma.productVariant.findFirst({ where: { tenantId } });
  const agent = request.agent(app);

  const cart = await agent
    .post(`/store/cart/${variant.productId}`)
    .set("X-Tenant-Slug", slug)
    .send({ variantId: variant.id });
  expect(cart.status).toBe(201);

  const res = await agent.post("/store/orders").set("X-Tenant-Slug", slug).send({
    fulfillmentMethod: "PICKUP",
    paymentMethod,
    contactName: "Juana Invitada",
    contactPhone: "264 412 3456",
  });
  expect(res.status).toBe(201);

  return { orderId: res.body.order.id, token: res.body.tracking.token };
}

const panel = (admin) => ({
  get: (path) => request(app).get(path).set("Cookie", cookieFor(admin)),
  post: (path, body = {}) => request(app).post(path).set("Cookie", cookieFor(admin)).send(body),
  patch: (path, body) => request(app).patch(path).set("Cookie", cookieFor(admin)).send(body),
});

const track = (slug, token) =>
  request(app).get(`/store/orders/track/${token}`).set("X-Tenant-Slug", slug);

async function advance(admin, orderId, status) {
  const res = await panel(admin).patch(`/orders/${orderId}`, { status });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

describe("ciclo de una orden de la tienda", () => {
  it("con seña: bloqueada hasta confirmar la seña, después Preparar la acepta", async () => {
    const { orderId, token } = await guestCheckout("acme", acme.id, "TRANSFER");
    const admin = panel(acmeAdmin);

    const before = await admin.get(`/orders/${orderId}`);
    expect(before.status).toBe(200);
    expect(before.body.order.status).toBe("NEW");
    expect(before.body.order.canProduce).toBe(false);
    const blockerCodes = before.body.order.blockers.map((b) => b.code ?? b);
    expect(blockerCodes).toContain("DEPOSIT_NOT_CONFIRMED");
    expect(blockerCodes).not.toContain("ORDER_NOT_REVIEWED");

    const early = await admin.patch(`/orders/${orderId}`, { status: "PROCESSING" });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe("DEPOSIT_NOT_CONFIRMED");

    const deposit = await admin.post(`/orders/${orderId}/confirm-deposit`);
    expect(deposit.status, JSON.stringify(deposit.body)).toBe(200);

    const unlocked = await admin.get(`/orders/${orderId}`);
    expect(unlocked.body.order.status).toBe("NEW");
    expect(unlocked.body.order.canProduce).toBe(true);

    await advance(acmeAdmin, orderId, "PROCESSING");
    const accepted = await prisma.order.findUnique({ where: { id: orderId } });
    expect(accepted.reviewedById).toBe(acmeAdmin.id);

    await advance(acmeAdmin, orderId, "READY");

    // El saldo por transferencia no se da por cobrado solo al entregar.
    const unpaid = await admin.patch(`/orders/${orderId}`, { status: "COMPLETED" });
    expect(unpaid.status).toBe(409);
    expect(unpaid.body.error.code).toBe("TRANSFER_NOT_CONFIRMED");

    const transfer = await admin.post(`/orders/${orderId}/confirm-transfer`);
    expect(transfer.status, JSON.stringify(transfer.body)).toBe(200);
    await advance(acmeAdmin, orderId, "COMPLETED");

    const done = await prisma.order.findUnique({
      where: { id: orderId },
      include: { statusHistory: { orderBy: { createdAt: "asc" } } },
    });
    expect(done.status).toBe("COMPLETED");
    expect(done.paymentStatus).toBe("PAID_IN_FULL");
    expect(done.statusHistory.map((h) => h.toStatus)).toEqual(
      expect.arrayContaining(["PROCESSING", "READY", "COMPLETED"])
    );
    expect(done.statusHistory.every((h) => h.trigger !== "AUTO")).toBe(true);

    const tracked = await track("acme", token);
    expect(tracked.status).toBe(200);
    expect(JSON.stringify(tracked.body)).toContain("COMPLETED");
  });

  it("sin seña y en efectivo: se puede preparar apenas entra", async () => {
    const { orderId } = await guestCheckout("shopco", shopco.id, "CASH");
    const admin = panel(shopcoAdmin);

    const before = await admin.get(`/orders/${orderId}`);
    expect(before.body.order.canProduce).toBe(true);
    expect(before.body.order.blockers).toEqual([]);

    await advance(shopcoAdmin, orderId, "PROCESSING");
    await advance(shopcoAdmin, orderId, "READY");
    await advance(shopcoAdmin, orderId, "COMPLETED");

    const done = await prisma.order.findUnique({ where: { id: orderId } });
    expect(done.status).toBe("COMPLETED");
    expect(done.reviewedById).toBe(shopcoAdmin.id);
    expect(done.paymentStatus).toBe("PAID_IN_FULL");
  });

  it("sin seña y por transferencia: espera a que se confirme la transferencia", async () => {
    const { orderId } = await guestCheckout("shopco", shopco.id, "TRANSFER");
    const admin = panel(shopcoAdmin);

    const early = await admin.patch(`/orders/${orderId}`, { status: "PROCESSING" });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe("TRANSFER_NOT_CONFIRMED");

    const transfer = await admin.post(`/orders/${orderId}/confirm-transfer`);
    expect(transfer.status, JSON.stringify(transfer.body)).toBe(200);

    await advance(shopcoAdmin, orderId, "PROCESSING");
    await advance(shopcoAdmin, orderId, "COMPLETED");

    const done = await prisma.order.findUnique({ where: { id: orderId } });
    expect(done.status).toBe("COMPLETED");
    expect(done.paymentStatus).toBe("PAID_IN_FULL");
  });

  it("cancelar una orden viva no pide aceptarla ni cobrarla", async () => {
    const { orderId } = await guestCheckout("acme", acme.id, "TRANSFER");

    await advance(acmeAdmin, orderId, "CANCELLED");

    const done = await prisma.order.findUnique({ where: { id: orderId } });
    expect(done.status).toBe("CANCELLED");
    expect(done.reviewedById).toBeNull();
  });
});
