import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { OrderModel } from "../modules/orders/orders.service.js";
import { seedTenants, cookieFor, bearerFor, markReady } from "./helpers.js";

let acme;
let acmeAdmin;
let acmeCustomer;
let acmeVariant;
let acmeProductId;

async function createCourier(overrides = {}) {
  return prisma.courier.create({
    data: { tenantId: acme.id, name: "Repartidor", phone: "5492644999999", isActive: true, ...overrides },
  });
}

async function createOrder(overrides = {}) {
  const order = await OrderModel.create({
    tenantId: acme.id,
    userId: acmeAdmin.id,
    items: [{ productId: acmeProductId, variantId: acmeVariant.id, quantity: 1 }],
    origin: "ADMIN",
    paymentMethod: "CASH",
    contactName: "Cliente de mostrador",
    ...overrides,
  });
  return markReady(order);
}

async function getDetail(orderId) {
  return request(app).get(`/orders/${orderId}`).set("Cookie", cookieFor(acmeAdmin));
}

beforeAll(async () => {
  ({ acme } = await seedTenants());
  acmeVariant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  acmeProductId = acmeVariant.productId;
  acmeAdmin = acme.users.find((u) => u.role === "ADMIN");
  acmeCustomer = acme.users.find((u) => u.role === "CUSTOMER");
});

afterAll(async () => {
  await prisma.$disconnect();
});

// `deliveryStatus` es un campo DERIVADO (fulfillmentMethod + courierId +
// status), no una columna ni un enum propio: no hay acción que mueva
// "asignado" a "salió" por separado, porque acá no se despacha a un
// repartidor hasta que está para llevarse lo que ya está LISTO.
describe("deliveryStatus (derivado, sin columna ni enum propio)", () => {
  it("PICKUP → null: no hay nada que rastrear", async () => {
    const order = await createOrder({ fulfillmentMethod: "PICKUP" });
    const res = await getDetail(order.id);

    expect(res.body.order.deliveryStatus).toBeNull();
  });

  it("DELIVERY recién creada, sin repartidor → PENDING", async () => {
    const order = await createOrder({
      fulfillmentMethod: "DELIVERY",
      addressText: "Av. Siempre Viva 742",
    });
    const res = await getDetail(order.id);

    expect(res.body.order.deliveryStatus).toBe("PENDING");
  });

  it("asignar NO es «en camino»: EN_ROUTE recién cuando sale la vuelta, sin tocar OrderStatus", async () => {
    const order = await createOrder({
      fulfillmentMethod: "DELIVERY",
      addressText: "Av. Siempre Viva 742",
    });
    const courier = await createCourier();

    const dispatch = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courier.id });

    // Con solo cadete asignado el cliente leía «Ya salió del local».
    const asignada = await getDetail(order.id);
    expect(asignada.body.order.deliveryStatus).toBe("PENDING");

    await request(app)
      .post(`/delivery-runs/${dispatch.body.order.deliveryRun.id}/depart`)
      .set("Cookie", cookieFor(acmeAdmin));

    const res = await getDetail(order.id);

    expect(res.body.order.deliveryStatus).toBe("EN_ROUTE");
    // Confirma que la orden como tal no se movió del semáforo: EN_ROUTE es
    // una etiqueta derivada, no un paso más del pipeline de OrderStatus.
    expect(res.body.order.status).toBe(order.status);
  });

  it("COMPLETED → DELIVERED, con o sin repartidor asignado", async () => {
    const order = await createOrder({
      fulfillmentMethod: "DELIVERY",
      addressText: "Av. Siempre Viva 742",
    });
    const courier = await createCourier({ phone: "5492644888880" });

    await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courier.id });

    // Directo por Prisma: `updateOrderStatus` invalida el cache de productos
    // (Redis), y a este test solo le interesa la etiqueta derivada.
    await prisma.order.update({ where: { id: order.id }, data: { status: "COMPLETED" } });

    const res = await getDetail(order.id);
    expect(res.body.order.deliveryStatus).toBe("DELIVERED");
  });

  it("una DELIVERY cancelada → null, no PENDING: no queda nada por entregar", async () => {
    const order = await createOrder({
      fulfillmentMethod: "DELIVERY",
      addressText: "Av. Siempre Viva 742",
    });

    await prisma.order.update({ where: { id: order.id }, data: { status: "CANCELLED" } });

    const res = await getDetail(order.id);
    expect(res.body.order.deliveryStatus).toBeNull();
  });

  it("el cliente también lo ve: viaja en `customerOrderView`, no solo en la del staff", async () => {
    // Dueña de la orden es la CUSTOMER, no el admin: así se ejercita la rama
    // `customerOrderView` (la que sirve `GET /store/orders/:id`), no la de staff.
    const order = await createOrder({
      userId: acmeCustomer.id,
      fulfillmentMethod: "DELIVERY",
      addressText: "Av. Siempre Viva 742",
    });

    const res = await request(app)
      .get(`/store/orders/${order.id}`)
      .set("X-Tenant-Slug", acme.slug)
      .set("Authorization", bearerFor(acmeCustomer));

    // El campo sale del bloque compartido `fulfillmentOf` — igual que
    // `addressText` o `deliveryFee`, no se filtra como `contactPhone`.
    expect(res.body.order.deliveryStatus).toBe("PENDING");
    expect(res.body.order.contactPhone).toBeUndefined();
  });
});
