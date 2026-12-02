import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants } from "./helpers.js";
import { priceItems } from "../modules/orders/internal/pricing.js";
import { GUEST_CART_COOKIE } from "../modules/cart/guest-cart.middleware.js";

// El stock de cada componente se validaba para UN combo y recién después se
// multiplicaba por la cantidad de combos: 3 combos de 2 cookies pasaban con 4
// cookies en stock.
let acme;
let cookie;
let combo;

beforeAll(async () => {
  ({ acme } = await seedTenants());

  cookie = await prisma.product.create({
    data: {
      tenantId: acme.id,
      name: "Cookie",
      type: "PRODUCTO",
      variants: {
        create: [{ tenantId: acme.id, price: 500, stock: 4, sku: "COOKIE-STOCK-4", isDefault: true }],
      },
    },
  });

  combo = await prisma.product.create({
    data: {
      tenantId: acme.id,
      name: "Combo dos cookies",
      type: "COMBO",
      isCombo: true,
      price: 900,
      comboMinItems: 2,
      comboMaxItems: 2,
    },
  });

  await prisma.comboAllowedProduct.create({
    data: { tenantId: acme.id, comboProductId: combo.id, allowedProductId: cookie.id },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

const seleccion = () => [{ productId: cookie.id, quantity: 2 }];

describe("stock de los componentes de un combo", () => {
  it("2 combos (4 cookies) con 4 en stock entran", async () => {
    const items = [{ productId: combo.id, quantity: 2, comboSelection: seleccion() }];

    const { pricedItems } = await priceItems(prisma, acme.id, items);

    expect(pricedItems[0].comboChildren[0].quantity).toBe(4);
  });

  it("3 combos (6 cookies) con 4 en stock → 409 INSUFFICIENT_STOCK", async () => {
    const items = [{ productId: combo.id, quantity: 3, comboSelection: seleccion() }];

    await expect(priceItems(prisma, acme.id, items)).rejects.toMatchObject({
      code: "INSUFFICIENT_STOCK",
      details: { solicitado: 6, disponible: 4 },
    });
  });

  it("el carrito tampoco deja sumar un tercer combo", async () => {
    const agregar = () =>
      request(app)
        .post(`/store/cart/combo/${combo.id}`)
        .set("X-Tenant-Slug", acme.slug)
        .set("Cookie", guestCookie ?? "")
        .send({ selection: seleccion() });

    let guestCookie;
    const primero = await agregar();
    expect(primero.status).toBe(201);
    guestCookie = primero.headers["set-cookie"]?.find((c) => c.startsWith(`${GUEST_CART_COOKIE}=`))?.split(";")[0];

    expect((await agregar()).status).toBe(201);

    const tercero = await agregar();
    expect(tercero.status).toBe(409);
    expect(tercero.body.error.code).toBe("INSUFFICIENT_STOCK");
  });

  it("cookies sueltas + un combo con cookies se suman contra el stock", async () => {
    const items = [
      { productId: cookie.id, quantity: 3 },
      { productId: combo.id, quantity: 1, comboSelection: seleccion() },
    ];

    await expect(priceItems(prisma, acme.id, items)).rejects.toMatchObject({
      code: "INSUFFICIENT_STOCK",
      details: { solicitado: 5, disponible: 4 },
    });
  });

  it("fijar la cantidad de un combo en el carrito valida el stock de sus componentes", async () => {
    const primero = await request(app)
      .post(`/store/cart/combo/${combo.id}`)
      .set("X-Tenant-Slug", acme.slug)
      .send({ selection: seleccion() });
    expect(primero.status).toBe(201);
    const guestCookie = primero.headers["set-cookie"]
      .find((c) => c.startsWith(`${GUEST_CART_COOKIE}=`))
      .split(";")[0];

    const fijar = (quantity) =>
      request(app)
        .put(`/store/cart/${combo.id}`)
        .set("X-Tenant-Slug", acme.slug)
        .set("Cookie", guestCookie)
        .send({ quantity });

    expect((await fijar(2)).status).toBe(200);
    const tres = await fijar(3);
    expect(tres.status).toBe(409);
    expect(tres.body.error.code).toBe("INSUFFICIENT_STOCK");
  });
});
