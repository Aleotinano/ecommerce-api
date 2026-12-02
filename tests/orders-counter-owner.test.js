/**
 * De quién es una venta de mostrador.
 *
 * El operador que la carga no es el cliente. Cuando el dueño de la orden salía
 * del token, el panel mostraba cada venta del local como si la hubiera comprado
 * el admin, el nombre del cliente terminaba siendo su username y el teléfono que
 * se tipeaba en el mostrador se guardaba en su cuenta.
 *
 * Lo que se prueba acá es esa frontera: la orden nace sin dueño, el operador
 * queda solo en el historial, y la ruta es del mostrador y de nadie más.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { ProductModel } from "../modules/catalog/products/products.service.js";
import { seedTenants, seedTenantConfig, cookieFor } from "./helpers.js";

let acme;
let acmeAdmin;
let adminCookie;
let customerCookie;
let galleta;

const CHECKOUT = { fulfillmentMethod: "PICKUP", paymentMethod: "CASH" };

async function venta(body) {
  return request(app)
    .post("/orders")
    .set("X-Tenant-Slug", "acme")
    .set("Cookie", adminCookie)
    .send({ ...CHECKOUT, ...body });
}

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id);

  acmeAdmin = acme.users.find((u) => u.role === "ADMIN");
  adminCookie = cookieFor(acmeAdmin);
  customerCookie = cookieFor(acme.users.find((u) => u.role === "CUSTOMER"));

  galleta = await ProductModel.create({
    tenantId: acme.id,
    name: "Galleta del mostrador",
    type: "PRODUCTO",
    variants: [{ price: 800, stock: 50 }],
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("la venta de mostrador no es del operador", () => {
  it("nace sin dueño y sin nombre prestado", async () => {
    const res = await venta({ items: [{ productId: galleta.id, quantity: 1 }] });

    expect(res.status).toBe(201);
    expect(res.body.order.user).toBeNull();

    const order = await prisma.order.findUnique({
      where: { id: res.body.order.id },
    });
    expect(order.userId).toBeNull();
    expect(order.contactName).toBeNull();
    expect(order.contactPhone).toBeNull();
  });

  it("el nombre que se tipea es el del cliente", async () => {
    const res = await venta({
      items: [{ productId: galleta.id, quantity: 1 }],
      contactName: "Vecina del 2B",
    });

    expect(res.status).toBe(201);
    expect(res.body.order.user).toBe("Vecina del 2B");
    expect(res.body.order.contactName).toBe("Vecina del 2B");
  });

  it("el teléfono del cliente no se le guarda en la cuenta al operador", async () => {
    const res = await venta({
      items: [{ productId: galleta.id, quantity: 1 }],
      contactName: "Cliente con teléfono",
      contactPhone: "2644123456",
    });

    expect(res.status).toBe(201);
    expect(res.body.order.contactPhone).toBe("5492644123456");

    const operador = await prisma.user.findUnique({
      where: { id: acmeAdmin.id },
      select: { phone: true },
    });
    expect(operador.phone).toBeNull();
  });

  it("quién la cargó queda en el historial", async () => {
    const res = await venta({ items: [{ productId: galleta.id, quantity: 1 }] });

    const [creada] = await prisma.orderStatusHistory.findMany({
      where: { orderId: res.body.order.id, toStatus: "NEW" },
    });
    expect(creada.changedById).toBe(acmeAdmin.id);
  });

  it("no aparece en los pedidos del operador", async () => {
    const res = await venta({ items: [{ productId: galleta.id, quantity: 1 }] });

    const mios = await request(app)
      .get("/orders")
      .set("X-Tenant-Slug", "acme")
      .set("Cookie", adminCookie);

    expect(mios.status).toBe(200);
    expect(mios.body.orders.map((o) => o.id)).not.toContain(res.body.order.id);
  });
});

describe("la ruta es del mostrador", () => {
  it("un CUSTOMER no puede cargar una venta como ADMIN", async () => {
    const res = await request(app)
      .post("/orders")
      .set("X-Tenant-Slug", "acme")
      .set("Cookie", customerCookie)
      .send({ ...CHECKOUT, items: [{ productId: galleta.id, quantity: 1 }] });

    expect(res.status).toBe(401);
  });

  it("sin items no hay nada que vender", async () => {
    const res = await venta({});

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("ITEMS_REQUIRED");
  });
});

describe("el tablero encuentra al cliente por su nombre", () => {
  it("busca por contactName aunque la orden no tenga cuenta", async () => {
    const creada = await venta({
      items: [{ productId: galleta.id, quantity: 1 }],
      contactName: "Rosalía Pereyra",
    });

    const res = await request(app)
      .get("/orders/all")
      .query({ search: "Pereyra" })
      .set("X-Tenant-Slug", "acme")
      .set("Cookie", adminCookie);

    expect(res.status).toBe(200);
    expect(res.body.orders.map((o) => o.id)).toContain(creada.body.order.id);
  });
});
