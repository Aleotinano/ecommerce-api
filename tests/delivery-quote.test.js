import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../lib/prisma.js";
import { app } from "../app.js";
import { CartModel } from "../services/cart.js";
import { seedTenants, seedTenantConfig, bearerFor } from "./helpers.js";

let acme;
let acmeVariant;
let acmeProductId;
let acmeCustomer;
let acmeCustomerBearer;

const ORIGIN = { lat: -34.6083, lng: -58.3712 };
const NEARBY = { lat: -34.6083 - 1.8 / 111, lng: -58.3712 };
const FAR_AWAY = { lat: -35.5, lng: -58.3712 };

const ITEM_PRICE = 4500;
const TIER1_PRICE = 1500;
const TIER2_PRICE = 3000;

async function setDeliveryTiers() {
  await prisma.deliveryTier.deleteMany({ where: { tenantId: acme.id } });
  await prisma.deliveryTier.createMany({
    data: [
      { tenantId: acme.id, maxKm: 5, price: TIER1_PRICE },
      { tenantId: acme.id, maxKm: 20, price: TIER2_PRICE },
    ],
  });
}

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id, {
    deliveryPricingEnabled: true,
    deliveryOriginLat: ORIGIN.lat,
    deliveryOriginLng: ORIGIN.lng,
    deliveryDistanceFactor: 1,
    deliveryFreeFrom: null,
  });
  await setDeliveryTiers();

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
    expect(res.body.pricing).toBe("TIERS");
  });

  it("dirección cerca → el escalón barato", async () => {
    const res = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", acmeCustomerBearer)
      .send({ lat: NEARBY.lat, lng: NEARBY.lng });

    expect(res.status).toBe(200);
    expect(res.body.fee).toBe(TIER1_PRICE);
    expect(res.body.tier).toMatchObject({ maxKm: 5, price: TIER1_PRICE });
  });

  it("dirección más lejos (dentro de zona) → el escalón caro", async () => {
    const further = { lat: -34.6083 - 8 / 111, lng: -58.3712 };
    const res = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", acmeCustomerBearer)
      .send({ lat: further.lat, lng: further.lng });

    expect(res.status).toBe(200);
    expect(res.body.fee).toBe(TIER2_PRICE);
  });

  it("fuera del último escalón → 400 OUT_OF_DELIVERY_RANGE, sugiere PICKUP", async () => {
    const res = await request(app)
      .post("/store/delivery/quote")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", acmeCustomerBearer)
      .send({ lat: FAR_AWAY.lat, lng: FAR_AWAY.lng });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("OUT_OF_DELIVERY_RANGE");
    expect(res.body.error.details.suggest).toBe("PICKUP");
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

    // `seedTenantConfig` es un upsert: Postgres valida el CHECK contra la fila
    // CANDIDATA de un eventual INSERT antes de resolver el conflicto (así
    // nunca llegue a insertarla), y esa candidata solo tiene los campos de
    // `overrides` — sin origen, `deliveryPricingEnabled: true` a secas viola
    // `TenantConfig_delivery_origin_required_check` aunque la fila real ya
    // tenga coordenadas. Se repiten acá para que la candidata también sea
    // válida.
    await seedTenantConfig(acme.id, {
      deliveryPricingEnabled: true,
      deliveryOriginLat: ORIGIN.lat,
      deliveryOriginLng: ORIGIN.lng,
    });
  });
});
