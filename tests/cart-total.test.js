import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, seedTenantConfig, bearerFor } from "./helpers.js";

// El carrito mostraba precios con su propia fórmula de descuento y no tenía total:
// el front sumaba. Ahora el total sale de `priceItems`, la misma función que cobra
// el checkout, y si el checkout no pasaría el carrito dice por qué.
let acme;
let customerBearer;
let medialuna;

function store(method, path) {
  return request(app)[method](path)
    .set("X-Tenant-Slug", acme.slug)
    .set("Authorization", customerBearer);
}

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id);
  customerBearer = bearerFor(acme.users.find((u) => u.role === "CUSTOMER"));

  medialuna = await prisma.product.create({
    data: {
      tenantId: acme.id,
      name: "Medialuna",
      type: "PRODUCTO",
      variants: {
        create: [{ tenantId: acme.id, price: 1000, stock: 10, sku: "MEDIALUNA-TOTAL", isDefault: true }],
      },
    },
  });

  const descuento = await prisma.discount.create({
    data: { tenantId: acme.id, name: "Docena", isActive: true },
  });
  await prisma.discountTier.create({
    data: { tenantId: acme.id, discountId: descuento.id, minQty: 3, discountPercentage: 10 },
  });
  await prisma.discountProduct.create({
    data: { tenantId: acme.id, discountId: descuento.id, productId: medialuna.id },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("total del carrito", () => {
  it("con descuento activo, el total del carrito es el de la orden que se crea", async () => {
    await store("delete", "/store/cart");
    for (let i = 0; i < 3; i++) {
      expect((await store("post", `/store/cart/${medialuna.id}`).send({})).status).toBe(201);
    }

    const carrito = await store("get", "/store/cart");
    expect(carrito.status).toBe(200);
    expect(carrito.body.total).toBe(2700);
    expect(carrito.body.checkoutError).toBeNull();
    expect(carrito.body.products[0]).toMatchObject({
      originalPrice: 1000,
      price: 900,
      promo: { minQty: 3, discountPercentage: 10 },
    });

    const orden = await store("post", "/store/orders").send({
      fulfillmentMethod: "PICKUP",
      paymentMethod: "CASH",
    });
    expect(orden.status).toBe(201);
    expect(orden.body.order.total).toBe(carrito.body.total);
  });

  it("si un producto dejó de estar disponible, el carrito se ve igual, sin total y con el motivo", async () => {
    await store("post", `/store/cart/${medialuna.id}`).send({});
    await prisma.product.update({ where: { id: medialuna.id }, data: { isActive: false } });

    try {
      const carrito = await store("get", "/store/cart");

      expect(carrito.status).toBe(200);
      expect(carrito.body.total).toBeNull();
      expect(carrito.body.checkoutError.code).toBe("PRODUCT_NOT_AVAILABLE");
      expect(carrito.body.products).toHaveLength(1);
      expect(carrito.body.products[0].price).toBe(1000);
    } finally {
      await prisma.product.update({ where: { id: medialuna.id }, data: { isActive: true } });
    }
  });

  it("un carrito vacío tiene total 0", async () => {
    await store("delete", "/store/cart");

    const carrito = await store("get", "/store/cart");

    expect(carrito.body.total).toBe(0);
    expect(carrito.body.products).toEqual([]);
  });
});
