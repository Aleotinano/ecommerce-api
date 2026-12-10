/**
 * Los pedidos del cliente que nadie aceptó se cancelan solos pasado el
 * vencimiento del tenant (`TenantConfig.orderExpiryHours`).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, seedTenantConfig, cookieFor } from "./helpers.js";
import { expireStaleOrders } from "../modules/orders/use-cases/expire.js";

const HOUR = 60 * 60 * 1000;

let acme;
let shopco;

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  await seedTenantConfig(acme.id);
  await seedTenantConfig(shopco.id, { storeName: "ShopCo", orderExpiryHours: 48 });
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function guestOrder(slug, tenantId, { hoursAgo }) {
  const variant = await prisma.productVariant.findFirst({
    where: { tenantId, product: { type: "PRODUCTO" } },
  });
  await prisma.productVariant.update({ where: { id: variant.id }, data: { stock: 50 } });

  const agent = request.agent(app);
  const cart = await agent
    .post(`/store/cart/${variant.productId}`)
    .set("X-Tenant-Slug", slug)
    .send({ variantId: variant.id });
  expect(cart.status, JSON.stringify(cart.body)).toBe(201);

  const res = await agent.post("/store/orders").set("X-Tenant-Slug", slug).send({
    fulfillmentMethod: "PICKUP",
    paymentMethod: "CASH",
    contactName: "Juana Invitada",
    contactPhone: "264 412 3456",
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);

  const id = res.body.order.id;
  await prisma.order.update({
    where: { id },
    data: { createdAt: new Date(Date.now() - hoursAgo * HOUR) },
  });
  return id;
}

const statusOf = async (id) => (await prisma.order.findUnique({ where: { id } })).status;

describe("vencimiento de pedidos sin aceptar", () => {
  it("cancela lo vencido con trigger AUTO y deja lo demás", async () => {
    const stale = await guestOrder("acme", acme.id, { hoursAgo: 25 });
    const fresh = await guestOrder("acme", acme.id, { hoursAgo: 2 });
    const longerExpiry = await guestOrder("shopco", shopco.id, { hoursAgo: 30 });

    const accepted = await guestOrder("acme", acme.id, { hoursAgo: 30 });
    const admin = acme.users.find((u) => u.role === "ADMIN");
    await prisma.order.update({
      where: { id: accepted },
      data: { reviewedById: admin.id, reviewedAt: new Date() },
    });

    const fromPanel = await guestOrder("acme", acme.id, { hoursAgo: 30 });
    await prisma.order.update({ where: { id: fromPanel }, data: { origin: "ADMIN" } });

    const withPayment = await guestOrder("acme", acme.id, { hoursAgo: 30 });
    await prisma.orderPayment.create({
      data: { tenantId: acme.id, orderId: withPayment, kind: "DEPOSIT", channel: "TRANSFER", amount: 100 },
    });

    const dry = await expireStaleOrders({ dryRun: true });
    expect(dry.found).toBeGreaterThanOrEqual(1);
    expect(await statusOf(stale)).toBe("NEW");

    const result = await expireStaleOrders();
    expect(result.expired).toContain(stale);
    expect(result.failed).toEqual([]);

    expect(await statusOf(stale)).toBe("CANCELLED");
    expect(await statusOf(fresh)).toBe("NEW");
    expect(await statusOf(longerExpiry)).toBe("NEW");
    expect(await statusOf(accepted)).toBe("NEW");
    expect(await statusOf(fromPanel)).toBe("NEW");
    expect(await statusOf(withPayment)).toBe("NEW");

    const history = await prisma.orderStatusHistory.findFirst({
      where: { orderId: stale, toStatus: "CANCELLED" },
    });
    expect(history.trigger).toBe("AUTO");
    expect(history.note).toContain("24 h");

    const again = await expireStaleOrders();
    expect(again.expired).not.toContain(stale);
  });

  it("respeta el vencimiento propio del tenant", async () => {
    const id = await guestOrder("shopco", shopco.id, { hoursAgo: 49 });

    await expireStaleOrders();

    expect(await statusOf(id)).toBe("CANCELLED");
  });
});

describe("PATCH /tenant-config orderExpiryHours", () => {
  it("el tenant lo edita, con un mínimo de 1 h y un máximo de 720 h", async () => {
    const cookie = cookieFor(acme.users.find((u) => u.role === "ADMIN"));
    const patch = (body) =>
      request(app).patch(`/tenant-config/${acme.id}`).set("Cookie", cookie).send(body);

    const ok = await patch({ orderExpiryHours: 12 });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.config.orderExpiryHours).toBe(12);

    expect((await patch({ orderExpiryHours: 0 })).status).toBe(400);
    expect((await patch({ orderExpiryHours: 721 })).status).toBe(400);

    await patch({ orderExpiryHours: 24 });
  });
});
