import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, loginAs } from "./helpers.js";

beforeAll(async () => {
  await seedTenants();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("auth multi-tenant (login por email)", () => {
  it("login sin email → 400", async () => {
    const res = await request(app)
      .post("/auth/login")
      .send({ password: "password123" });

    expect(res.status).toBe(400);
  });

  it("login con email inexistente → 401 INVALID_CREDENTIALS", async () => {
    const res = await request(app)
      .post("/auth/login")
      .send({ email: "nadie@fantasma.com", password: "password123" });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("login con password incorrecta → 401 INVALID_CREDENTIALS", async () => {
    const res = await request(app)
      .post("/auth/login")
      .send({ email: "admin@acme.com", password: "wrong" });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("login válido devuelve cookie, tenant.slug y /me incluye tenantId", async () => {
    const login = await loginAs(app, { email: "admin@acme.com" });

    expect(login.res.status).toBe(200);
    expect(login.res.body.tenant.slug).toBe("acme");
    expect(login.cookie).toBeDefined();

    const me = await request(app).get("/auth/me").set("Cookie", login.cookie);
    expect(me.status).toBe(200);
    expect(me.body.usuario.tenantId).toBeTypeOf("number");
    expect(me.body.tenant.slug).toBe("acme");
  });

  // El panel guarda `usuario` del login como sesión y recién lo reemplaza con
  // `/auth/me` al recargar: si faltan campos, las pantallas que los leen (la
  // Configuración, con `tenantId`) quedan rotas hasta ese F5.
  it("el usuario del login es el mismo que devuelve /auth/me", async () => {
    const login = await loginAs(app, { email: "admin@acme.com" });
    const me = await request(app).get("/auth/me").set("Cookie", login.cookie);

    expect(login.res.body.usuario).toEqual(me.body.usuario);
  });

  it("/auth/me trae el nombre de la base, no el del token", async () => {
    const login = await loginAs(app, { email: "admin@acme.com" });
    const admin = await prisma.user.findFirst({ where: { email: "admin@acme.com" } });
    await prisma.user.update({ where: { id: admin.id }, data: { username: "renombrado" } });

    try {
      const me = await request(app).get("/auth/me").set("Cookie", login.cookie);
      expect(me.body.usuario.username).toBe("renombrado");
    } finally {
      await prisma.user.update({ where: { id: admin.id }, data: { username: admin.username } });
    }
  });

  it("emails distintos resuelven a tenants distintos", async () => {
    const acme = await loginAs(app, { email: "admin@acme.com" });
    const shopco = await loginAs(app, { email: "admin@shopco.com" });

    expect(acme.res.status).toBe(200);
    expect(shopco.res.status).toBe(200);
    expect(acme.res.body.tenant.slug).toBe("acme");
    expect(shopco.res.body.tenant.slug).toBe("shopco");
  });
});
