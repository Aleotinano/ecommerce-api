/**
 * "Conectar Mercado Pago" por OAuth: el link con el `state` firmado, la vuelta que
 * canjea el código y la renovación de los tokens antes de que venzan.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { randomBytes } from "node:crypto";
import request from "supertest";

process.env.SECRET_ENC_KEY ||= randomBytes(32).toString("hex");
process.env.MERCADOPAGO_CLIENT_ID = "123456";
process.env.MERCADOPAGO_CLIENT_SECRET = "platform-secret";

// La red a Mercado Pago es lo único que se reemplaza.
const { exchangeMock, refreshMock, verifyMock } = vi.hoisted(() => ({
  exchangeMock: vi.fn(),
  refreshMock: vi.fn(),
  verifyMock: vi.fn(),
}));
vi.mock("../shared/infra/mercadopago-oauth.js", async (importOriginal) => ({
  ...(await importOriginal()),
  exchangeCode: exchangeMock,
  refreshToken: refreshMock,
}));
vi.mock("../shared/infra/mercadopago-account.js", async (importOriginal) => ({
  ...(await importOriginal()),
  verifyAccessToken: verifyMock,
}));

const prisma = (await import("../shared/infra/prisma.js")).default;
const { app } = await import("../app.js");
const { DEFAULTS } = await import("../config.js");
const { decryptSecret, encryptSecret } = await import("../shared/infra/crypto.js");
const { MercadoPagoOAuthModel } = await import("../modules/payments/oauth.service.js");
const { seedTenants, seedTenantConfig, cookieFor } = await import("./helpers.js");

const DAY_MS = 24 * 60 * 60 * 1000;

let shopco;
let admin;

beforeAll(async () => {
  ({ shopco } = await seedTenants());
  await seedTenantConfig(shopco.id, {
    storeName: "ShopCo",
    mercadoPagoAccessToken: null,
    mercadoPagoUserId: null,
    mercadoPagoRefreshToken: null,
    mercadoPagoTokenExpiresAt: null,
    mercadoPagoCheckoutEnabled: false,
  });
  admin = shopco.users.find((u) => u.role === "ADMIN");
});

beforeEach(() => {
  exchangeMock.mockReset();
  refreshMock.mockReset();
  verifyMock.mockReset();
});

afterAll(async () => {
  await prisma.$disconnect();
});

const connect = () =>
  request(app).post("/mercadopago/oauth/connect").set("Cookie", cookieFor(admin)).send();

async function stateFromConnect() {
  const res = await connect();
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return new URL(res.body.url).searchParams.get("state");
}

const callback = (query) => request(app).get("/mercadopago/oauth/callback").query(query);

const redirectParams = (res) => {
  expect(res.status).toBe(302);
  const url = new URL(res.headers.location);
  expect(url.origin + url.pathname).toBe(new URL("/dashboard/config", DEFAULTS.APP_URL).toString());
  return Object.fromEntries(url.searchParams);
};

const configOf = () => prisma.tenantConfig.findUnique({ where: { tenantId: shopco.id } });

function tokens(overrides = {}) {
  return {
    ok: true,
    accessToken: "APP_USR-oauth-access",
    refreshToken: "TG-oauth-refresh",
    userId: "888000111",
    expiresAt: new Date(Date.now() + 180 * DAY_MS),
    ...overrides,
  };
}

const patchConfig = (body) =>
  request(app).patch(`/tenant-config/${shopco.id}`).set("Cookie", cookieFor(admin)).send(body);

describe("conectar Mercado Pago", () => {
  it("el link lleva la app de la plataforma, la vuelta al backend y un state", async () => {
    const res = await connect();

    expect(res.status).toBe(200);
    const url = new URL(res.body.url);
    expect(url.origin).toBe("https://auth.mercadopago.com.ar");
    expect(url.searchParams.get("client_id")).toBe("123456");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/mercadopago\/oauth\/callback$/);
    expect(url.searchParams.get("state")).toBeTruthy();
  });

  it("la vuelta canjea el código, guarda los tokens cifrados y el cobro online espera a que lo activen", async () => {
    const state = await stateFromConnect();
    exchangeMock.mockResolvedValue(tokens());

    const res = await callback({ code: "TG-code", state });

    expect(redirectParams(res)).toEqual({ mercadopago: "connected" });
    expect(exchangeMock).toHaveBeenCalledWith("TG-code");

    const config = await configOf();
    expect(decryptSecret(config.mercadoPagoAccessToken)).toBe("APP_USR-oauth-access");
    expect(decryptSecret(config.mercadoPagoRefreshToken)).toBe("TG-oauth-refresh");
    expect(config.mercadoPagoUserId).toBe("888000111");
    expect(config.mercadoPagoTokenExpiresAt).toBeInstanceOf(Date);

    const offersCheckout = async () =>
      (await request(app).get("/store/config").set("X-Tenant-Slug", "shopco")).body.mercadoPagoCheckout;
    expect(await offersCheckout()).toBe(false);

    const enabled = await patchConfig({ mercadoPagoCheckoutEnabled: true });
    expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
    expect(enabled.body.config.mercadoPagoCheckoutEnabled).toBe(true);
    expect(await offersCheckout()).toBe(true);
  });

  it("desconectar apaga el cobro online y sin cuenta no se puede activar", async () => {
    await prisma.tenantConfig.update({
      where: { tenantId: shopco.id },
      data: {
        mercadoPagoAccessToken: encryptSecret("APP_USR-oauth-access"),
        mercadoPagoUserId: "888000111",
        mercadoPagoCheckoutEnabled: true,
      },
    });

    const off = await patchConfig({ mercadoPagoAccessToken: null });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.config.mercadoPagoCheckoutEnabled).toBe(false);

    const res = await patchConfig({ mercadoPagoCheckoutEnabled: true });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("MERCADOPAGO_ACCOUNT_NOT_CONNECTED");
  });

  it("un state adulterado no conecta nada", async () => {
    const state = await stateFromConnect();

    const res = await callback({ code: "TG-code", state: `${state}x` });

    expect(redirectParams(res)).toEqual({ mercadopago: "error", code: "MERCADOPAGO_OAUTH_STATE_INVALID" });
    expect(exchangeMock).not.toHaveBeenCalled();
  });

  it("si el comercio cancela en Mercado Pago, vuelve al panel con el motivo", async () => {
    const res = await callback({ error: "access_denied" });

    expect(redirectParams(res)).toEqual({ mercadopago: "error", code: "ACCESS_DENIED" });
  });

  it("un código que MP rechaza vuelve con error", async () => {
    const state = await stateFromConnect();
    exchangeMock.mockResolvedValue({ ok: false, rejected: true, status: 400, reason: "invalid_grant" });

    const res = await callback({ code: "TG-viejo", state });

    expect(redirectParams(res)).toEqual({ mercadopago: "error", code: "MERCADOPAGO_OAUTH_REJECTED" });
  });

  it("en la demo no se puede conectar una cuenta", async () => {
    await prisma.tenant.update({ where: { id: shopco.id }, data: { isDemo: true } });
    try {
      const res = await connect();

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("DEMO_READ_ONLY");
    } finally {
      await prisma.tenant.update({ where: { id: shopco.id }, data: { isDemo: false } });
    }
  });

  it("pegar un token a mano borra lo que había del OAuth", async () => {
    await prisma.tenantConfig.update({
      where: { tenantId: shopco.id },
      data: {
        mercadoPagoAccessToken: encryptSecret("APP_USR-oauth-access"),
        mercadoPagoUserId: "888000111",
        mercadoPagoRefreshToken: encryptSecret("TG-oauth-refresh"),
        mercadoPagoTokenExpiresAt: new Date(Date.now() + 100 * DAY_MS),
      },
    });
    verifyMock.mockResolvedValue({ ok: true, userId: "999" });

    const res = await request(app)
      .patch(`/tenant-config/${shopco.id}`)
      .set("Cookie", cookieFor(admin))
      .send({ mercadoPagoAccessToken: "APP_USR-pegado-a-mano" });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const config = await configOf();
    expect(config.mercadoPagoUserId).toBe("999");
    expect(config.mercadoPagoRefreshToken).toBeNull();
    expect(config.mercadoPagoTokenExpiresAt).toBeNull();
  });
});

describe("renovación de tokens", () => {
  async function connectedExpiringIn(days) {
    await prisma.tenantConfig.update({
      where: { tenantId: shopco.id },
      data: {
        mercadoPagoAccessToken: encryptSecret("APP_USR-viejo"),
        mercadoPagoUserId: "888000111",
        mercadoPagoRefreshToken: encryptSecret("TG-refresh-viejo"),
        mercadoPagoTokenExpiresAt: new Date(Date.now() + days * DAY_MS),
      },
    });
  }

  it("renueva el que vence en menos de 30 días y guarda el refresh nuevo", async () => {
    await connectedExpiringIn(10);
    refreshMock.mockResolvedValue(tokens({ accessToken: "APP_USR-nuevo", refreshToken: "TG-refresh-nuevo" }));

    const summary = await MercadoPagoOAuthModel.refreshExpiring();

    expect(summary).toMatchObject({ renewed: 1, disconnected: 0, failed: 0 });
    expect(refreshMock).toHaveBeenCalledWith("TG-refresh-viejo");
    const config = await configOf();
    expect(decryptSecret(config.mercadoPagoAccessToken)).toBe("APP_USR-nuevo");
    expect(decryptSecret(config.mercadoPagoRefreshToken)).toBe("TG-refresh-nuevo");
  });

  it("no toca el que vence más adelante", async () => {
    await connectedExpiringIn(120);

    const summary = await MercadoPagoOAuthModel.refreshExpiring();

    expect(summary.renewed).toBe(0);
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("si MP rechaza la renovación, la cuenta queda desconectada", async () => {
    await connectedExpiringIn(5);
    refreshMock.mockResolvedValue({ ok: false, rejected: true, status: 400, reason: "invalid_grant" });

    const summary = await MercadoPagoOAuthModel.refreshExpiring();

    expect(summary.disconnected).toBe(1);
    const config = await configOf();
    expect(config.mercadoPagoAccessToken).toBeNull();
    expect(config.mercadoPagoUserId).toBeNull();
    expect(config.mercadoPagoRefreshToken).toBeNull();
  });

  it("si MP no responde, no desconecta: se reintenta mañana", async () => {
    await connectedExpiringIn(5);
    refreshMock.mockResolvedValue({ ok: false, rejected: false, reason: "ETIMEDOUT" });

    const summary = await MercadoPagoOAuthModel.refreshExpiring();

    expect(summary.failed).toBe(1);
    expect((await configOf()).mercadoPagoUserId).toBe("888000111");
  });
});
