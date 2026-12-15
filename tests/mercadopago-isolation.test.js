/**
 * Dos comercios con Mercado Pago conectado A LA VEZ. Los otros tests de MP usan un
 * cliente que ignora el token que recibe, así que pasarían igual aunque un comercio
 * cobrara con la cuenta de otro. Acá cada token abre una cuenta distinta.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { randomBytes } from "node:crypto";
import request from "supertest";

process.env.SECRET_ENC_KEY ||= randomBytes(32).toString("hex");
process.env.MERCADOPAGO_CLIENT_ID = "123456";
process.env.MERCADOPAGO_CLIENT_SECRET = "platform-secret";

const { mp, exchangeMock, refreshMock } = vi.hoisted(() => ({
  mp: { accounts: {}, down: false },
  exchangeMock: vi.fn(),
  refreshMock: vi.fn(),
}));
vi.mock("../shared/infra/mercadopago-oauth.js", async (importOriginal) => ({
  ...(await importOriginal()),
  exchangeCode: exchangeMock,
  refreshToken: refreshMock,
}));
vi.mock("../shared/infra/mercadopago-account.js", () => ({
  verifyAccessToken: async (token) => {
    if (mp.down) return { ok: false, rejected: false };
    const { userId } = mp.accounts[token];
    return { ok: true, userId, nickname: `NICK-${userId}`, email: `${userId}@mp.test` };
  },
  preferenceClientFor: (token) => ({
    create: async ({ body }) => {
      const account = mp.accounts[token];
      account.preferences.push(body);
      return { id: `pref-${account.userId}`, init_point: `https://mp.test/${account.userId}` };
    },
  }),
  paymentClientFor: (token) => ({
    get: async ({ id }) => {
      const payment = mp.accounts[token].payments[id];
      if (!payment) throw Object.assign(new Error("not found"), { status: 404 });
      return payment;
    },
  }),
}));

const prisma = (await import("../shared/infra/prisma.js")).default;
const { app } = await import("../app.js");
const { decryptSecret, encryptSecret } = await import("../shared/infra/crypto.js");
const { MercadoPagoOAuthModel } = await import("../modules/payments/oauth.service.js");
const { seedTenants, seedTenantConfig, cookieFor } = await import("./helpers.js");

const DAY_MS = 24 * 60 * 60 * 1000;
const stores = {
  acme: { token: "APP_USR-acme", refresh: "TG-acme", userId: "111000111" },
  shopco: { token: "APP_USR-shopco", refresh: "TG-shopco", userId: "222000222" },
};

beforeAll(async () => {
  const seeded = await seedTenants();
  for (const slug of Object.keys(stores)) {
    stores[slug].id = seeded[slug].id;
    stores[slug].admin = seeded[slug].users.find((u) => u.role === "ADMIN");
  }
});

beforeEach(async () => {
  mp.down = false;
  exchangeMock.mockReset();
  refreshMock.mockReset();
  for (const { id, token, refresh, userId } of Object.values(stores)) {
    mp.accounts[token] = { userId, preferences: [], payments: {} };
    await seedTenantConfig(id, {
      mercadoPagoAccessToken: encryptSecret(token),
      mercadoPagoRefreshToken: encryptSecret(refresh),
      mercadoPagoUserId: userId,
      mercadoPagoTokenExpiresAt: new Date(Date.now() + 180 * DAY_MS),
      mercadoPagoCheckoutEnabled: true,
    });
  }
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function mpOrder(slug) {
  const tenantId = stores[slug].id;
  const variant = await prisma.productVariant.findFirst({
    where: { tenantId, product: { type: "PRODUCTO" } },
  });
  await prisma.productVariant.update({ where: { id: variant.id }, data: { stock: 50 } });

  const agent = request.agent(app);
  await agent
    .post(`/store/cart/${variant.productId}`)
    .set("X-Tenant-Slug", slug)
    .send({ variantId: variant.id });
  const res = await agent.post("/store/orders").set("X-Tenant-Slug", slug).send({
    fulfillmentMethod: "PICKUP",
    paymentMethod: "MERCADOPAGO",
    contactName: "Juana Invitada",
    contactPhone: "264 412 3456",
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { order: res.body.order, token: res.body.tracking.token };
}

const payLink = (slug, token) =>
  request(app).post(`/store/mercadopago/track/${token}`).set("X-Tenant-Slug", slug).send();

const webhook = (slug, paymentId) =>
  request(app)
    .post(`/mercadopago/webhook/${stores[slug].id}`)
    .send({ type: "payment", data: { id: paymentId } });

// Un pago aprobado que existe solo en la cuenta de `slug`.
function payInAccountOf(slug, id, order) {
  mp.accounts[stores[slug].token].payments[id] = {
    id,
    status: "approved",
    collector_id: Number(stores[slug].userId),
    external_reference: String(order.id),
    transaction_amount: Number(order.total),
  };
}

const paymentsOf = (order) => prisma.orderPayment.count({ where: { orderId: order.id } });

const tokensOf = async (slug) => {
  const config = await prisma.tenantConfig.findUnique({ where: { tenantId: stores[slug].id } });
  return {
    token: decryptSecret(config.mercadoPagoAccessToken),
    refresh: decryptSecret(config.mercadoPagoRefreshToken),
    userId: config.mercadoPagoUserId,
  };
};

const expectUntouched = async (slug) => {
  const { token, refresh, userId } = stores[slug];
  expect(await tokensOf(slug)).toEqual({ token, refresh, userId });
};

describe("dos comercios con Mercado Pago conectado", () => {
  it("cada link de pago se crea en la cuenta de su comercio, también a la vez", async () => {
    const orders = { acme: await mpOrder("acme"), shopco: await mpOrder("shopco") };

    const links = await Promise.all(
      ["acme", "shopco", "acme", "shopco"].map(async (slug) => ({
        slug,
        res: await payLink(slug, orders[slug].token),
      }))
    );

    for (const { slug, res } of links) {
      expect(res.body.init_point).toBe(`https://mp.test/${stores[slug].userId}`);
    }
    for (const slug of ["acme", "shopco"]) {
      const { preferences } = mp.accounts[stores[slug].token];
      expect(preferences).toHaveLength(2);
      for (const pref of preferences) {
        expect(pref.external_reference).toBe(String(orders[slug].order.id));
        expect(pref.notification_url).toMatch(new RegExp(`/webhook/${stores[slug].id}$`));
      }
    }
  });

  it("el pago de un comercio solo se anota con el aviso de ese comercio", async () => {
    const { order } = await mpOrder("acme");
    payInAccountOf("acme", "7001", order);

    expect((await webhook("shopco", "7001")).body.result).toBe("IGNORED");
    expect(await paymentsOf(order)).toBe(0);

    expect((await webhook("acme", "7001")).body.result).toBe("PAID");
    expect(await paymentsOf(order)).toBe(1);
  });

  it("un pago real en la cuenta de un comercio no salda la orden de otro", async () => {
    const { order } = await mpOrder("acme");
    payInAccountOf("shopco", "7002", order);

    for (const slug of ["shopco", "acme"]) {
      expect((await webhook(slug, "7002")).body.result).toBe("IGNORED");
    }
    expect(await paymentsOf(order)).toBe(0);
  });

  it("conectar la cuenta de un comercio no toca la del otro", async () => {
    const connect = await request(app)
      .post("/mercadopago/oauth/connect")
      .set("Cookie", cookieFor(stores.acme.admin))
      .set("X-Tenant-Slug", "shopco")
      .send();
    const state = new URL(connect.body.url).searchParams.get("state");
    exchangeMock.mockResolvedValue({
      ok: true,
      accessToken: "APP_USR-acme-nueva",
      refreshToken: "TG-acme-nueva",
      userId: "333000333",
      expiresAt: new Date(Date.now() + 180 * DAY_MS),
    });

    // La vuelta de MP llega con la sesión de otro comercio abierta: manda el state.
    const res = await request(app)
      .get("/mercadopago/oauth/callback")
      .set("Cookie", cookieFor(stores.shopco.admin))
      .query({ code: "TG-code", state });

    expect(new URL(res.headers.location).searchParams.get("mercadopago")).toBe("connected");
    expect(await tokensOf("acme")).toEqual({
      token: "APP_USR-acme-nueva",
      refresh: "TG-acme-nueva",
      userId: "333000333",
    });
    await expectUntouched("shopco");
  });

  it("al renovar, cada comercio recibe los tokens de su propio refresh", async () => {
    await prisma.tenantConfig.updateMany({
      where: { tenantId: { in: Object.values(stores).map((s) => s.id) } },
      data: { mercadoPagoTokenExpiresAt: new Date(Date.now() + DAY_MS) },
    });
    const bySlug = (refresh) => Object.values(stores).find((s) => s.refresh === refresh);
    refreshMock.mockImplementation(async (refresh) => ({
      ok: true,
      accessToken: `${bySlug(refresh).token}-2`,
      refreshToken: `${refresh}-2`,
      userId: bySlug(refresh).userId,
      expiresAt: new Date(Date.now() + 180 * DAY_MS),
    }));

    await MercadoPagoOAuthModel.refreshExpiring();

    for (const [slug, s] of Object.entries(stores)) {
      expect(await tokensOf(slug)).toEqual({
        token: `${s.token}-2`,
        refresh: `${s.refresh}-2`,
        userId: s.userId,
      });
    }
  });

  describe("qué cuenta está conectada", () => {
    const account = (slug) =>
      request(app).get("/mercadopago/account").set("Cookie", cookieFor(stores[slug].admin));

    it("cada panel ve la suya, sin el token", async () => {
      for (const [slug, { userId, token }] of Object.entries(stores)) {
        const res = await account(slug);
        expect(res.body).toEqual({
          userId,
          nickname: `NICK-${userId}`,
          email: `${userId}@mp.test`,
          usedByOtherStore: false,
        });
        expect(res.text).not.toContain(token);
      }
    });

    it("avisa si otra tienda usa la misma, sin decir cuál", async () => {
      await prisma.tenantConfig.update({
        where: { tenantId: stores.acme.id },
        data: { mercadoPagoUserId: stores.shopco.userId },
      });

      const res = await account("shopco");

      expect(res.body.usedByOtherStore).toBe(true);
      expect(res.text).not.toMatch(/acme/i);
    });

    it("si Mercado Pago no responde, igual dice el número de cuenta", async () => {
      mp.down = true;

      const res = await account("acme");

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ userId: stores.acme.userId, nickname: null, email: null });
    });

    it("sin sesión no responde, y sin cuenta conectada es un 409", async () => {
      expect((await request(app).get("/mercadopago/account")).status).toBe(401);

      await prisma.tenantConfig.update({
        where: { tenantId: stores.acme.id },
        data: {
          mercadoPagoAccessToken: null,
          mercadoPagoUserId: null,
          mercadoPagoRefreshToken: null,
          mercadoPagoTokenExpiresAt: null,
        },
      });
      const res = await account("acme");
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("MERCADOPAGO_ACCOUNT_NOT_CONNECTED");
    });
  });

  it("el admin de un comercio no ve ni cambia la cuenta de otro", async () => {
    const cookie = cookieFor(stores.acme.admin);
    const path = `/tenant-config/${stores.shopco.id}`;

    const read = await request(app).get(path).set("Cookie", cookie);
    const write = await request(app).patch(path).set("Cookie", cookie).send({ mercadoPagoAccessToken: null });

    expect(read.status).toBe(403);
    expect(JSON.stringify(read.body)).not.toContain(stores.shopco.userId);
    expect(write.status).toBe(403);
    await expectUntouched("shopco");
  });
});
