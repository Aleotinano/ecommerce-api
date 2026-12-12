import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import express from "express";
import request from "supertest";

import { envSchema } from "../shared/schemas/env.schema.js";

const TEMPLATE = "https://{slug}.omise.com.ar";
const STORE = "https://mesa-dulce.omise.com.ar";
const PANEL = "https://app.omise.com.ar";

const base = {
  DATABASE_URL: "postgres://x",
  SECRET_JWT_KEY: "x",
  BASE_URL: "https://api.omise.com.ar",
};

describe("una tienda por subdominio", () => {
  let middleWare, storeUrlFor, buildVerifyUrl, getReturnOptions;

  // `DEFAULTS` e `isProd` se evalúan al cargar los módulos.
  beforeAll(async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ORIGINS", PANEL);
    vi.stubEnv("STORE_APP_URL", `${TEMPLATE}/`);
    vi.resetModules();

    ({ middleWare } = await import("../shared/middleware/cors.js"));
    ({ storeUrlFor } = await import("../shared/utils/store-url.js"));
    ({ buildVerifyUrl } = await import("../modules/auth/users.service.js"));
    ({ getReturnOptions } = await import("../modules/payments/lib/checkout-options.js"));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const call = (method, path, origin) => {
    const app = express();
    app.use(middleWare());
    app.use((_req, res) => res.json({ ok: true }));
    app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ code: err.code }));

    const req = request(app)[method](path).set("Origin", origin);
    return method === "options" ? req.set("Access-Control-Request-Method", "POST") : req;
  };

  it("los links salen con el subdominio de cada comercio", () => {
    expect(storeUrlFor("pastaia")).toBe("https://pastaia.omise.com.ar");
    expect(buildVerifyUrl("abc", { audience: "customer", tenantSlug: "mesa-dulce" })).toBe(
      `${STORE}/me/verify-email?token=abc`
    );
    expect(getReturnOptions("tok", "mesa-dulce")).toMatchObject({
      back_urls: { success: `${STORE}/pedido/tok` },
      auto_return: "approved",
    });
  });

  it("sin slug falla en vez de mandar a alguien a una URL rota", () => {
    expect(() => storeUrlFor()).toThrow(/slug/);
  });

  it.each(["/store", "/store/products", "/store/cart/items", "/order-statuses"])(
    "deja entrar a una tienda a %s sin estar en ORIGINS",
    async (path) => {
      const res = await call("get", path, STORE);

      expect(res.status).toBe(200);
      expect(res.headers["access-control-allow-origin"]).toBe(STORE);
      expect((await call("options", path, STORE)).status).toBe(204);
    }
  );

  it.each(["/auth/login", "/orders/1/confirm-transfer", "/products", "/storefront", "/orders/store", "//store"])(
    "no deja a una tienda operar el panel por %s",
    async (path) => {
      for (const method of ["options", "post"]) {
        const res = await call(method, path, STORE);

        expect(res.status).toBe(403);
        expect(res.headers["access-control-allow-origin"]).toBeUndefined();
      }
    }
  );

  it("el panel sigue entrando por ORIGINS", async () => {
    expect((await call("post", "/auth/login", PANEL)).status).toBe(200);
  });

  it.each([
    "https://atacante.test",
    "https://a.b.omise.com.ar",
    "https://omise.com.ar.atacante.test",
    "http://mesa-dulce.omise.com.ar",
  ])("tampoco abre /store a %s", async (origin) => {
    expect((await call("get", "/store/products", origin)).status).toBe(403);
  });
});

describe("validación de STORE_APP_URL al arrancar", () => {
  const parse = (STORE_APP_URL) => envSchema.safeParse({ ...base, STORE_APP_URL });

  it.each([TEMPLATE, `${TEMPLATE}/`, "https://tienda.test", "http://localhost:3000", undefined])(
    "acepta %s",
    (url) => {
      expect(parse(url).success).toBe(true);
    }
  );

  it.each([
    "https://{slug}.com.ar",
    "https://{tenant}.omise.com.ar",
    "https://*.omise.com.ar",
    "https://tienda-{slug}.omise.com.ar",
    "https://{slug}.omise.com.ar/tienda",
    "https://omise.com.ar/{slug}",
  ])("rechaza %s", (url) => {
    const res = parse(url);

    expect(res.success).toBe(false);
    expect(res.error.issues[0].path).toEqual(["STORE_APP_URL"]);
  });
});
