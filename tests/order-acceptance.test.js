/**
 * Aceptar una orden del cliente es pasarla a producción.
 *
 * No hay un paso de "revisar" obligatorio antes de "Preparar": la persona que la
 * mueve la acepta, y queda sellada en `reviewedById`/`reviewedAt`. Lo único que
 * sigue rebotando es un cambio sin persona detrás (el webhook de MercadoPago).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { OrderModel } from "../modules/orders/orders.service.js";
import { CartModel } from "../modules/cart/cart.service.js";
import { seedTenants, seedTenantConfig, cookieFor } from "./helpers.js";

let acme;
let acmeAdmin;
let acmeCustomer;
let acmeVariant;

async function storeOrder() {
  await CartModel.add({
    tenantId: acme.id,
    userId: acmeCustomer.id,
    productId: acmeVariant.productId,
    variantId: acmeVariant.id,
  });
  return OrderModel.create({
    tenantId: acme.id,
    userId: acmeCustomer.id,
    origin: "STORE",
    fulfillmentMethod: "PICKUP",
    paymentMethod: "CASH",
  });
}

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id);
  acmeVariant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  acmeAdmin = acme.users.find((u) => u.role === "ADMIN");
  acmeCustomer = acme.users.find((u) => u.role === "CUSTOMER");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Aceptación de una orden de la tienda", () => {
  it("el panel la ve lista para producir sin pasar por la revisión", async () => {
    const order = await storeOrder();

    const res = await request(app)
      .get(`/orders/${order.id}`)
      .set("Cookie", cookieFor(acmeAdmin));

    expect(res.status).toBe(200);
    expect(res.body.order.canProduce).toBe(true);
    expect(res.body.order.blockers).toEqual([]);
  });

  it("Preparar la acepta: pasa a PROCESSING y sella quién y cuándo", async () => {
    const order = await storeOrder();

    const res = await request(app)
      .patch(`/orders/${order.id}`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ status: "PROCESSING" });

    expect(res.status).toBe(200);
    const saved = await prisma.order.findUnique({ where: { id: order.id } });
    expect(saved.status).toBe("PROCESSING");
    expect(saved.reviewedById).toBe(acmeAdmin.id);
    expect(saved.reviewedAt).toBeInstanceOf(Date);
  });

  it("también la acepta si se completa directo desde NEW", async () => {
    const order = await storeOrder();

    await OrderModel.updateOrderStatus({
      tenantId: acme.id,
      orderId: order.id,
      status: "COMPLETED",
      changedById: acmeAdmin.id,
    });

    const saved = await prisma.order.findUnique({ where: { id: order.id } });
    expect(saved.status).toBe("COMPLETED");
    expect(saved.reviewedById).toBe(acmeAdmin.id);
  });

  it("no pisa la aceptación de quien ya la había revisado", async () => {
    const order = await storeOrder();
    await OrderModel.reviewOrder({
      tenantId: acme.id,
      orderId: order.id,
      reviewedById: acmeCustomer.id,
    });
    const reviewed = await prisma.order.findUnique({ where: { id: order.id } });

    await OrderModel.updateOrderStatus({
      tenantId: acme.id,
      orderId: order.id,
      status: "PROCESSING",
      changedById: acmeAdmin.id,
    });

    const saved = await prisma.order.findUnique({ where: { id: order.id } });
    expect(saved.reviewedById).toBe(acmeCustomer.id);
    expect(saved.reviewedAt).toEqual(reviewed.reviewedAt);
  });

  it("sin una persona detrás (webhook) y sin aceptar, rebota", async () => {
    const order = await storeOrder();

    await expect(
      OrderModel.updateOrderStatus({
        tenantId: acme.id,
        orderId: order.id,
        status: "COMPLETED",
        trigger: "GATEWAY",
      })
    ).rejects.toMatchObject({ code: "ORDER_NOT_REVIEWED" });

    const saved = await prisma.order.findUnique({ where: { id: order.id } });
    expect(saved.status).toBe("NEW");
  });
});
