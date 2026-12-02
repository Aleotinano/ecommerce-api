import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, loginAs, bearerFor } from "./helpers.js";

let acme;
let shopco;
let acmeCookie;
let shopcoCookie;

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  ({ cookie: acmeCookie } = await loginAs(app, { email: "admin@acme.com" }));
  ({ cookie: shopcoCookie } = await loginAs(app, { email: "admin@shopco.com" }));
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("isolation cross-tenant", () => {
  it("GET /categories devuelve solo las del tenant logueado", async () => {
    const acmeRes = await request(app)
      .get("/categories")
      .set("Cookie", acmeCookie);
    const shopcoRes = await request(app)
      .get("/categories")
      .set("Cookie", shopcoCookie);

    expect(acmeRes.status).toBe(200);
    expect(shopcoRes.status).toBe(200);

    const acmeNames = acmeRes.body.map((c) => c.name);
    const shopcoNames = shopcoRes.body.map((c) => c.name);

    expect(acmeNames).toContain("Remeras");
    expect(acmeNames).not.toContain("Electrónica");
    expect(shopcoNames).toContain("Electrónica");
    expect(shopcoNames).not.toContain("Remeras");
  });

  it("acme intenta leer categoría de shopco por id → 404", async () => {
    const shopcoCategoryId = shopco.categories[0].id;

    const res = await request(app)
      .get(`/categories/${shopcoCategoryId}`)
      .set("Cookie", acmeCookie);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("CATEGORY_NOT_FOUND");
  });

  it("acme intenta leer producto de shopco → 404", async () => {
    const shopcoProductId = shopco.categories[0].products[0].id;

    const res = await request(app)
      .get(`/products/${shopcoProductId}`)
      .set("Cookie", acmeCookie);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("PRODUCT_NOT_FOUND");
  });

  it("acme no puede agregar producto de shopco al carrito", async () => {
    const shopcoProductId = shopco.categories[0].products[0].id;
    const shopcoVariantId = shopco.categories[0].products[0].variants[0].id;

    const res = await request(app)
      .post(`/store/cart/${shopcoProductId}`)
      .set("X-Tenant-Slug", acme.slug)
      .send({ variantId: shopcoVariantId });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("PRODUCT_NOT_FOUND");
  });

  it("GET sin cookie → 401 (catálogo ya no es público)", async () => {
    const res = await request(app).get("/categories");
    expect(res.status).toBe(401);
  });

  it("acme no puede editar una dirección de un cliente de shopco → 404", async () => {
    const shopcoCustomer = shopco.users.find((u) => u.role === "CUSTOMER");
    const address = await prisma.userAddress.create({
      data: {
        tenantId: shopco.id,
        userId: shopcoCustomer.id,
        label: "casa shopco",
        addressText: "Calle Shopco 1",
      },
    });

    const acmeCustomer = acme.users.find((u) => u.role === "CUSTOMER");
    const res = await request(app)
      .patch(`/store/addresses/${address.id}`)
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", bearerFor(acmeCustomer))
      .send({ label: "robada" });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("ADDRESS_NOT_FOUND");
  });

  it("token de acme con X-Tenant-Slug de shopco → 403 (corta verifyStoreToken)", async () => {
    const acmeCustomer = acme.users.find((u) => u.role === "CUSTOMER");

    const res = await request(app)
      .get("/store/addresses")
      .set("X-Tenant-Slug", "shopco")
      .set("Authorization", bearerFor(acmeCustomer));

    expect(res.status).toBe(403);
  });

  it("GET /couriers devuelve solo los repartidores del tenant logueado", async () => {
    await prisma.courier.createMany({
      data: [
        { tenantId: acme.id, name: "Repartidor Acme", phone: "5492641000001" },
        { tenantId: shopco.id, name: "Repartidor Shopco", phone: "5492641000002" },
      ],
    });

    const acmeRes = await request(app).get("/couriers").set("Cookie", acmeCookie);
    const shopcoRes = await request(app).get("/couriers").set("Cookie", shopcoCookie);

    expect(acmeRes.body.map((c) => c.name)).toContain("Repartidor Acme");
    expect(acmeRes.body.map((c) => c.name)).not.toContain("Repartidor Shopco");
    expect(shopcoRes.body.map((c) => c.name)).toContain("Repartidor Shopco");
    expect(shopcoRes.body.map((c) => c.name)).not.toContain("Repartidor Acme");
  });

  it("acme lee un repartidor de shopco por id → 404 COURIER_NOT_FOUND", async () => {
    const shopcoCourier = await prisma.courier.create({
      data: { tenantId: shopco.id, name: "Solo shopco", phone: "5492641000003" },
    });

    const res = await request(app)
      .get(`/couriers/${shopcoCourier.id}`)
      .set("Cookie", acmeCookie);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("COURIER_NOT_FOUND");
  });

  it("GET /delivery/tiers devuelve solo los escalones propios", async () => {
    await prisma.deliveryTier.deleteMany({ where: { tenantId: { in: [acme.id, shopco.id] } } });
    await prisma.deliveryTier.createMany({
      data: [
        { tenantId: acme.id, maxKm: 5, price: 1500 },
        { tenantId: shopco.id, maxKm: 8, price: 3000 },
      ],
    });

    const acmeRes = await request(app).get("/delivery/tiers").set("Cookie", acmeCookie);
    const shopcoRes = await request(app).get("/delivery/tiers").set("Cookie", shopcoCookie);

    expect(acmeRes.body.map((t) => t.maxKm)).toEqual([5]);
    expect(shopcoRes.body.map((t) => t.maxKm)).toEqual([8]);
  });

  it("misma coordenada, distinto X-Tenant-Slug → cotizaciones distintas (el origen sale del tenant resuelto)", async () => {
    await prisma.tenantConfig.upsert({
      where: { tenantId: acme.id },
      update: { deliveryPricingEnabled: true, deliveryOriginLat: -34.6083, deliveryOriginLng: -58.3712 },
      create: {
        tenantId: acme.id,
        deliveryPricingEnabled: true,
        deliveryOriginLat: -34.6083,
        deliveryOriginLng: -58.3712,
      },
    });
    await prisma.tenantConfig.upsert({
      where: { tenantId: shopco.id },
      update: { deliveryPricingEnabled: true, deliveryOriginLat: -31.5, deliveryOriginLng: -68.5 },
      create: {
        tenantId: shopco.id,
        deliveryPricingEnabled: true,
        deliveryOriginLat: -31.5,
        deliveryOriginLng: -68.5,
      },
    });

    const point = { lat: -34.61, lng: -58.38 }; // cerca de acme, lejísimos de shopco
    const acmeRes = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .send(point);
    const shopcoRes = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "shopco")
      .send(point);

    expect(acmeRes.status).toBe(200);
    // Shopco está a cientos de km de ese punto (fuera de cualquier escalón
    // que tenga cargado): la cotización se rechaza — prueba justamente que el
    // origen usado fue el de shopco, no el de acme.
    expect(shopcoRes.status).toBe(400);
    expect(["OUT_OF_DELIVERY_RANGE", "DELIVERY_PRICING_NOT_CONFIGURED"]).toContain(
      shopcoRes.body.error.code
    );
  });
});

describe("register multi-tenant", () => {
  it("mismo username pero distintos emails y tenants → OK", async () => {
    const a = await request(app).post("/auth/register").send({
      username: "cliente1",
      password: "secret123",
      email: "c1@x.com",
      tenantName: "Tienda A",
    });

    const b = await request(app).post("/auth/register").send({
      username: "cliente1",
      password: "secret123",
      email: "c2@x.com",
      tenantName: "Tienda B",
    });

    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
  });

  // El login del panel busca el email en todas las tiendas: con dos admins con el
  // mismo email, uno de los dos no podía entrar nunca.
  it("email de un admin de otra tienda → 409 EMAIL_TAKEN", async () => {
    const res = await request(app).post("/auth/register").send({
      username: "otro_user",
      password: "secret123",
      email: "c1@x.com",
      tenantName: "Tienda C",
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMAIL_TAKEN");
    expect(await prisma.tenant.findUnique({ where: { slug: "tienda-c" } })).toBeNull();
  });

  it("email de un cliente de otra tienda → 201: las cuentas de cliente no entran al panel", async () => {
    const res = await request(app).post("/auth/register").send({
      username: "duena",
      password: "secret123",
      email: "customer@acme.com",
      tenantName: "Tienda D",
    });

    expect(res.status).toBe(201);
  });

  it("tenantName que slugifica a uno existente → 409 TENANT_EXISTS", async () => {
    const res = await request(app).post("/auth/register").send({
      username: "founderx",
      password: "secret123",
      email: "fx@x.com",
      tenantName: "acme",
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("TENANT_EXISTS");
  });
});
