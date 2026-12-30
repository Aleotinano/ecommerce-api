import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { CartModel } from "../modules/cart/cart.service.js";
import { seedTenants, seedTenantConfig, bearerFor } from "./helpers.js";

let acme;
let acmeVariant;
let acmeProductId;
let acmeCustomer;
let acmeCustomerBearer;

const ORIGIN = { lat: -34.6083, lng: -58.3712 };
const NEARBY = { lat: -34.6083 - 1.8 / 111, lng: -58.3712 };
const FAR_AWAY = { lat: -35.5, lng: -58.3712 };

// 1500, y 800 más pasados los 5 km. Hasta 20 km. NEARBY queda a 1,8 km.
const PRICING = {
  deliveryPricingEnabled: true,
  deliveryOriginLat: ORIGIN.lat,
  deliveryOriginLng: ORIGIN.lng,
  deliveryBasePrice: 1500,
  deliveryFarKm: 5,
  deliveryFarExtra: 800,
  deliveryMaxKm: 20,
};
const NEARBY_FEE = 1500;

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id, { ...PRICING, deliveryFreeFrom: null });

  acmeVariant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  acmeProductId = acmeVariant.productId;
  acmeCustomer = acme.users.find((u) => u.role === "CUSTOMER");
  acmeCustomerBearer = bearerFor(acmeCustomer);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("POST /store/delivery/quote — cuánto sale el envío antes de confirmar", () => {
  it("sin auth (invitado) → 200: el checkout de invitado tiene que poder cotizar", async () => {
    const res = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .send({ lat: NEARBY.lat, lng: NEARBY.lng });

    expect(res.status).toBe(200);
    expect(res.body.pricing).toBe("FIXED");
  });

  it("cerca: el precio general, sin extra", async () => {
    const res = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", acmeCustomerBearer)
      .send({ lat: NEARBY.lat, lng: NEARBY.lng });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      pricing: "FIXED",
      fee: NEARBY_FEE,
      freeApplied: false,
      farApplied: false,
      freeFrom: null,
      distanceKm: 1.8,
      zone: null,
      currency: "ARS",
    });
  });

  it("lejos: suma el extra y lo dice", async () => {
    const further = { lat: -34.6083 - 8 / 111, lng: -58.3712 };
    const res = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", acmeCustomerBearer)
      .send({ lat: further.lat, lng: further.lng });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ fee: 2300, farApplied: true, distanceKm: 8 });
  });

  it("más allá de la distancia máxima → 400, sugiere retiro y no dice por qué", async () => {
    const res = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", acmeCustomerBearer)
      .send({ lat: FAR_AWAY.lat, lng: FAR_AWAY.lng });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("OUT_OF_DELIVERY_RANGE");
    expect(res.body.error.details).toEqual({ suggest: "PICKUP" });
  });

  it("lat sin lng → 400", async () => {
    const res = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", acmeCustomerBearer)
      .send({ lat: NEARBY.lat });

    expect(res.status).toBe(400);
  });

  it("itemsTotal en el body se rechaza — el subtotal sale del carrito, no del cliente", async () => {
    const res = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", acmeCustomerBearer)
      .send({ lat: NEARBY.lat, lng: NEARBY.lng, itemsTotal: 999999 });

    expect(res.status).toBe(400);
  });

  it("carrito por encima de deliveryFreeFrom → fee 0, freeApplied true", async () => {
    await seedTenantConfig(acme.id, { deliveryFreeFrom: 4000 });
    await CartModel.add({
      tenantId: acme.id,
      userId: acmeCustomer.id,
      productId: acmeProductId,
      variantId: acmeVariant.id,
    });

    const res = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", acmeCustomerBearer)
      .send({ lat: NEARBY.lat, lng: NEARBY.lng });

    expect(res.status).toBe(200);
    expect(res.body.fee).toBe(0);
    expect(res.body.freeApplied).toBe(true);

    await prisma.cartItem.deleteMany({ where: { cart: { tenantId: acme.id, userId: acmeCustomer.id } } });
    await seedTenantConfig(acme.id, { deliveryFreeFrom: null });
  });

  it("tenant sin cobro de envío → 200, pricing MANUAL, fee null", async () => {
    await seedTenantConfig(acme.id, { deliveryPricingEnabled: false });

    const res = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", acmeCustomerBearer)
      .send({ lat: NEARBY.lat, lng: NEARBY.lng });

    expect(res.status).toBe(200);
    expect(res.body.pricing).toBe("MANUAL");
    expect(res.body.fee).toBeNull();

    // Es un upsert, y Postgres valida los CHECK también contra la fila del INSERT que no
    // llega a hacer: prenderlo sin repetir local y precio los viola.
    await seedTenantConfig(acme.id, PRICING);
  });
});
