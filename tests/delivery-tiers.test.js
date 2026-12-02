import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, seedTenantConfig, cookieFor } from "./helpers.js";

let acme;
let shopco;
let acmeAdmin;
let acmeCustomer;
let shopcoAdmin;

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  await seedTenantConfig(acme.id);
  await seedTenantConfig(shopco.id);

  acmeAdmin = acme.users.find((u) => u.role === "ADMIN");
  acmeCustomer = acme.users.find((u) => u.role === "CUSTOMER");
  shopcoAdmin = shopco.users.find((u) => u.role === "ADMIN");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("PUT /delivery/tiers — la tabla de precios de envío del tenant", () => {
  it("sin auth → 401", async () => {
    const res = await request(app)
      .put("/delivery/tiers")
      .send({ tiers: [{ maxKm: 5, price: 1500 }] });
    expect(res.status).toBe(401);
  });

  it("CUSTOMER no puede escribir escalones → 401", async () => {
    const res = await request(app)
      .put("/delivery/tiers")
      .set("Cookie", cookieFor(acmeCustomer))
      .send({ tiers: [{ maxKm: 5, price: 1500 }] });
    expect(res.status).toBe(401);
  });

  it("ADMIN reemplaza el set completo → 200, ordenado ascendente", async () => {
    const res = await request(app)
      .put("/delivery/tiers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({
        tiers: [
          { maxKm: 10, price: 2500 },
          { maxKm: 5, price: 1500 },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.tiers.map((t) => t.maxKm)).toEqual([5, 10]);
  });

  it("GET /delivery/tiers devuelve lo que se acaba de cargar", async () => {
    const res = await request(app)
      .get("/delivery/tiers")
      .set("Cookie", cookieFor(acmeAdmin));

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
  });

  it("maxKm duplicado → 400 DELIVERY_TIER_DUPLICATE_MAXKM", async () => {
    const res = await request(app)
      .put("/delivery/tiers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({
        tiers: [
          { maxKm: 5, price: 1500 },
          { maxKm: 5, price: 2000 },
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("DELIVERY_TIER_DUPLICATE_MAXKM");
  });

  it("precio que no crece con la distancia → 400 DELIVERY_TIER_NOT_INCREASING", async () => {
    const res = await request(app)
      .put("/delivery/tiers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({
        tiers: [
          { maxKm: 5, price: 2000 },
          { maxKm: 10, price: 1500 },
        ],
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("DELIVERY_TIER_NOT_INCREASING");
  });

  it("maxKm 0 o negativo → 400 de validación", async () => {
    const res = await request(app)
      .put("/delivery/tiers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ tiers: [{ maxKm: 0, price: 1000 }] });

    expect(res.status).toBe(400);
  });

  it("set vacío → 200, borra todos los escalones", async () => {
    const res = await request(app)
      .put("/delivery/tiers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ tiers: [] });

    expect(res.status).toBe(200);
    expect(res.body.tiers).toEqual([]);
  });
});

describe("aislamiento entre tenants", () => {
  it("los escalones de un tenant no se ven ni se pisan desde otro", async () => {
    await request(app)
      .put("/delivery/tiers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ tiers: [{ maxKm: 5, price: 1500 }] });

    await request(app)
      .put("/delivery/tiers")
      .set("Cookie", cookieFor(shopcoAdmin))
      .send({ tiers: [{ maxKm: 8, price: 3000 }] });

    const acmeTiers = await request(app)
      .get("/delivery/tiers")
      .set("Cookie", cookieFor(acmeAdmin));
    const shopcoTiers = await request(app)
      .get("/delivery/tiers")
      .set("Cookie", cookieFor(shopcoAdmin));

    expect(acmeTiers.body.map((t) => t.maxKm)).toEqual([5]);
    expect(shopcoTiers.body.map((t) => t.maxKm)).toEqual([8]);
  });
});
