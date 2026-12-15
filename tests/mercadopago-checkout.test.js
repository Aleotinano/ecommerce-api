/**
 * Cobro con el checkout de Mercado Pago en la cuenta de cada comercio: el link se
 * pide con el token de seguimiento (sin cuenta de cliente) y el webhook verifica
 * el pago preguntándole a MP con el token del comercio.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { randomBytes } from "node:crypto";
import request from "supertest";

process.env.SECRET_ENC_KEY ||= randomBytes(32).toString("hex");

// La red a Mercado Pago es lo único que se reemplaza.
const { getPaymentMock, createPreferenceMock } = vi.hoisted(() => ({
  getPaymentMock: vi.fn(),
  createPreferenceMock: vi.fn(),
}));
vi.mock("../shared/infra/mercadopago-account.js", () => ({
  verifyAccessToken: vi.fn(),
  paymentClientFor: () => ({ get: getPaymentMock, search: vi.fn() }),
  preferenceClientFor: () => ({ create: createPreferenceMock }),
}));

const prisma = (await import("../shared/infra/prisma.js")).default;
const { app } = await import("../app.js");
const { encryptSecret } = await import("../shared/infra/crypto.js");
const { invalidateTenantConfigCache } = await import("../modules/tenants/tenant-config.service.js");
const { cookieFor, seedTenants, seedTenantConfig } = await import("./helpers.js");

const MP_USER = "777000123";
const HOUR = 60 * 60 * 1000;

let acme;
let shopco;

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  await seedTenantConfig(shopco.id, {
    storeName: "ShopCo",
    mercadoPagoAccessToken: encryptSecret("APP_USR-tenant-token"),
    mercadoPagoUserId: MP_USER,
    mercadoPagoCheckoutEnabled: true,
  });
  await seedTenantConfig(acme.id, { mercadoPagoAccessToken: null, mercadoPagoUserId: null });
});

beforeEach(() => {
  getPaymentMock.mockReset();
  createPreferenceMock.mockReset();
  createPreferenceMock.mockResolvedValue({ id: "pref-1", init_point: "https://mp.test/checkout/pref-1" });
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function guestOrder(slug, tenantId, paymentMethod) {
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

  return agent.post("/store/orders").set("X-Tenant-Slug", slug).send({
    fulfillmentMethod: "PICKUP",
    paymentMethod,
    contactName: "Juana Invitada",
    contactPhone: "264 412 3456",
  });
}

async function mpOrder() {
  const res = await guestOrder("shopco", shopco.id, "MERCADOPAGO");
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { order: res.body.order, token: res.body.tracking.token };
}

const payLink = (token, slug = "shopco") =>
  request(app).post(`/store/mercadopago/track/${token}`).set("X-Tenant-Slug", slug).send();

const webhook = (tenantId, paymentId) =>
  request(app)
    .post(`/mercadopago/webhook/${tenantId}`)
    .send({ type: "payment", data: { id: paymentId } });

function approvedPayment(order, overrides = {}) {
  return {
    id: 5550001,
    status: "approved",
    collector_id: Number(MP_USER),
    external_reference: String(order.id),
    transaction_amount: Number(order.total),
    ...overrides,
  };
}

describe("checkout con Mercado Pago", () => {
  it("la tienda ofrece pagar online con la cuenta conectada y el cobro activado", async () => {
    const conMp = await request(app).get("/store/config").set("X-Tenant-Slug", "shopco");
    const sinMp = await request(app).get("/store/config").set("X-Tenant-Slug", "acme");

    expect(conMp.body.mercadoPagoCheckout).toBe(true);
    expect(sinMp.body.mercadoPagoCheckout).toBe(false);
    expect(JSON.stringify(conMp.body)).not.toContain(MP_USER);
  });

  it("sin cuenta conectada no se puede elegir Mercado Pago", async () => {
    const res = await guestOrder("acme", acme.id, "MERCADOPAGO");

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("MERCADOPAGO_ACCOUNT_NOT_CONNECTED");
  });

  it("con la cuenta conectada y el cobro apagado no se ofrece, pero lo ya pedido se paga", async () => {
    const { order, token } = await mpOrder();
    await prisma.tenantConfig.update({
      where: { tenantId: shopco.id },
      data: { mercadoPagoCheckoutEnabled: false },
    });
    await invalidateTenantConfigCache(shopco.id);

    try {
      const store = await request(app).get("/store/config").set("X-Tenant-Slug", "shopco");
      expect(store.body.mercadoPagoCheckout).toBe(false);

      const rejected = await guestOrder("shopco", shopco.id, "MERCADOPAGO");
      expect(rejected.status).toBe(400);
      expect(rejected.body.error.code).toBe("PAYMENT_METHOD_NOT_ENABLED");

      expect((await payLink(token)).status).toBe(201);

      getPaymentMock.mockResolvedValue(approvedPayment(order, { id: 5550099 }));
      expect((await webhook(shopco.id, "5550099")).status).toBe(200);
      const payments = await prisma.orderPayment.findMany({ where: { orderId: order.id } });
      expect(payments).toHaveLength(1);
    } finally {
      await prisma.tenantConfig.update({
        where: { tenantId: shopco.id },
        data: { mercadoPagoCheckoutEnabled: true },
      });
      await invalidateTenantConfigCache(shopco.id);
    }
  });

  it("el link se pide con el token de seguimiento y cobra lo que falta en la cuenta del comercio", async () => {
    const { order, token } = await mpOrder();

    const res = await payLink(token);

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toEqual({ init_point: "https://mp.test/checkout/pref-1", amount: Number(order.total) });

    const { body } = createPreferenceMock.mock.calls[0][0];
    expect(body.items).toHaveLength(1);
    expect(body.items[0].unit_price).toBe(Number(order.total));
    expect(body.external_reference).toBe(String(order.id));
    expect(body.notification_url).toMatch(new RegExp(`/mercadopago/webhook/${shopco.id}$`));
    expect(new URL(body.back_urls.success).pathname).toBe(`/pedido/${token}`);
  });

  it("el link vence con el pedido sin aceptar, y a las 24 h si ya se aceptó", async () => {
    const { order, token } = await mpOrder();
    const createdAt = new Date(Date.now() - 20 * HOUR);
    await prisma.order.update({ where: { id: order.id }, data: { createdAt } });

    const expirationOf = async () => {
      expect((await payLink(token)).status).toBe(201);
      const { body } = createPreferenceMock.mock.calls.at(-1)[0];
      expect(body.expires).toBe(true);
      expect(body.expiration_date_to).toMatch(/-03:00$/);
      return new Date(body.expiration_date_to).getTime();
    };

    expect(await expirationOf()).toBe(createdAt.getTime() + 24 * HOUR);

    const admin = shopco.users.find((u) => u.role === "ADMIN");
    await prisma.order.update({
      where: { id: order.id },
      data: { reviewedById: admin.id, reviewedAt: new Date() },
    });
    expect(Math.abs((await expirationOf()) - (Date.now() + 24 * HOUR))).toBeLessThan(10_000);
  });

  it("un pedido vencido que el cron todavía no canceló no genera link", async () => {
    const { order, token } = await mpOrder();
    await prisma.order.update({
      where: { id: order.id },
      data: { createdAt: new Date(Date.now() - 25 * HOUR) },
    });

    const res = await payLink(token);

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_CANCELLED");
    expect(createPreferenceMock).not.toHaveBeenCalled();
  });

  it("un pedido que no es de Mercado Pago no genera link", async () => {
    const res = await guestOrder("shopco", shopco.id, "CASH");
    expect(res.status).toBe(201);

    const link = await payLink(res.body.tracking.token);

    expect(link.status).toBe(409);
    expect(link.body.error.code).toBe("PAYMENT_METHOD_NOT_MERCADOPAGO");
  });

  it("el token de un tenant no sirve bajo el slug de otro", async () => {
    const { token } = await mpOrder();

    const res = await payLink(token, "acme");

    expect(res.status).toBe(404);
    expect(createPreferenceMock).not.toHaveBeenCalled();
  });
});

describe("webhook de Mercado Pago por comercio", () => {
  it("un pago aprobado se anota una sola vez y no mueve el estado", async () => {
    const { order, token } = await mpOrder();
    getPaymentMock.mockResolvedValue(approvedPayment(order));

    const first = await webhook(shopco.id, "5550001");
    const repeated = await webhook(shopco.id, "5550001");

    expect(first.body.result).toBe("PAID");
    expect(repeated.body.result).toBe("ALREADY_RECORDED");
    expect(getPaymentMock).toHaveBeenCalledWith({ id: "5550001" });

    const payments = await prisma.orderPayment.findMany({ where: { orderId: order.id } });
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ channel: "GATEWAY", kind: "PAYMENT", amount: Number(order.total) });

    const after = await prisma.order.findUnique({ where: { id: order.id } });
    expect(after.status).toBe("NEW");
    expect(after.paymentId).toBe("5550001");

    const link = await payLink(token);
    expect(link.status).toBe(409);
    expect(link.body.error.code).toBe("ORDER_ALREADY_PAID");
  });

  it("un pago sobre un pedido cancelado se anota, no lo reabre y se puede devolver", async () => {
    const { order } = await mpOrder();
    await prisma.order.update({ where: { id: order.id }, data: { status: "CANCELLED" } });
    getPaymentMock.mockResolvedValue(approvedPayment(order, { id: 5550006 }));

    expect((await webhook(shopco.id, "5550006")).body.result).toBe("PAID_ON_CANCELLED");
    expect((await webhook(shopco.id, "5550006")).body.result).toBe("ALREADY_RECORDED");

    const paid = await prisma.order.findUnique({ where: { id: order.id }, include: { payments: true } });
    expect(paid).toMatchObject({ status: "CANCELLED", paymentStatus: "APPROVED", stockCommittedAt: null });
    expect(paid.payments).toHaveLength(1);

    const cookie = cookieFor(shopco.users.find((u) => u.role === "ADMIN"));
    const register = (body) =>
      request(app).post(`/orders/${order.id}/payments`).set("Cookie", cookie).send(body);

    const charge = await register({ kind: "PAYMENT", channel: "CASH", amount: 10 });
    expect(charge.status).toBe(409);
    expect(charge.body.error.code).toBe("ORDER_ALREADY_CANCELLED");

    const refund = await register({ kind: "REFUND", channel: "GATEWAY", amount: Number(order.total) });
    expect(refund.status, JSON.stringify(refund.body)).toBe(201);
    expect(refund.body.order).toMatchObject({ status: "CANCELLED", paymentStatus: "REFUNDED" });
  });

  it("un pago que no cobró la cuenta del comercio se ignora", async () => {
    const { order } = await mpOrder();
    getPaymentMock.mockResolvedValue(approvedPayment(order, { id: 5550002, collector_id: 123 }));

    const res = await webhook(shopco.id, "5550002");

    expect(res.status).toBe(200);
    expect(res.body.result).toBe("IGNORED");
    expect(await prisma.orderPayment.count({ where: { orderId: order.id } })).toBe(0);
  });

  it("un pago que la cuenta no tiene (aviso inventado) se ignora", async () => {
    getPaymentMock.mockRejectedValue(Object.assign(new Error("not found"), { status: 404 }));

    const res = await webhook(shopco.id, "999");

    expect(res.status).toBe(200);
    expect(res.body.result).toBe("IGNORED");
  });

  it("la referencia a una orden de otro tenant no se anota", async () => {
    const res = await guestOrder("acme", acme.id, "CASH");
    const ajena = res.body.order;
    getPaymentMock.mockResolvedValue(approvedPayment(ajena, { id: 5550003 }));

    const hook = await webhook(shopco.id, "5550003");

    expect(hook.body.result).toBe("IGNORED");
    expect(await prisma.orderPayment.count({ where: { orderId: ajena.id } })).toBe(0);
  });

  it("un aviso para un tenant sin cuenta conectada se ignora sin preguntarle a MP", async () => {
    const res = await webhook(acme.id, "5550004");

    expect(res.status).toBe(200);
    expect(res.body.result).toBe("IGNORED");
    expect(getPaymentMock).not.toHaveBeenCalled();
  });

  it("un pago todavía no aprobado no se anota", async () => {
    const { order } = await mpOrder();
    getPaymentMock.mockResolvedValue(approvedPayment(order, { id: 5550005, status: "in_process" }));

    const res = await webhook(shopco.id, "5550005");

    expect(res.body.result).toBe("NOT_APPROVED");
    expect(await prisma.orderPayment.count({ where: { orderId: order.id } })).toBe(0);
  });
});
