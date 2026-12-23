import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { OrderModel } from "../modules/orders/orders.service.js";
import { CartModel } from "../modules/cart/cart.service.js";
import { seedTenants, seedTenantConfig, cookieFor, markReady } from "./helpers.js";

let acme;
let acmeAdmin;
let acmeCustomer;
let acmeVariant;
let acmeProductId;

async function createCourier(overrides = {}) {
  return prisma.courier.create({
    data: {
      tenantId: acme.id,
      name: "Juan Reparto",
      phone: "5492644999999",
      isActive: true,
      ...overrides,
    },
  });
}

// Orden de mostrador DELIVERY lista para producir: ADMIN nace ya "revisada",
// CASH no exige confirmar transferencia. Es el caso simple para probar el
// despacho en sí sin arrastrar el resto de los guards de `assertCanProduce`.
async function createDispatchableOrder(overrides) {
  return markReady(await createCounterOrder(overrides));
}

async function createCounterOrder(overrides = {}) {
  return OrderModel.create({
    tenantId: acme.id,
    userId: acmeAdmin.id,
    items: [{ productId: acmeProductId, variantId: acmeVariant.id, quantity: 1 }],
    origin: "ADMIN",
    fulfillmentMethod: "DELIVERY",
    addressText: "Av. Siempre Viva 742",
    paymentMethod: "CASH",
    contactName: "Cliente de mostrador",
    ...overrides,
  });
}

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id);

  acmeVariant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  acmeProductId = acmeVariant.productId;
  acmeAdmin = acme.users.find((u) => u.role === "ADMIN");
  acmeCustomer = acme.users.find((u) => u.role === "CUSTOMER");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("POST /orders/:id/dispatch — asignar repartidor", () => {
  it("sin auth → 401", async () => {
    const order = await createDispatchableOrder();
    const courier = await createCourier();

    const res = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .send({ courierId: courier.id });

    expect(res.status).toBe(401);
  });

  it("asigna un repartidor: courierId, dispatchedAt y el link de WhatsApp con su teléfono", async () => {
    const order = await createDispatchableOrder();
    const courier = await createCourier({ phone: "5492644111111" });

    const res = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courier.id });

    expect(res.status).toBe(200);
    expect(res.body.order.courier).toEqual({ id: courier.id, name: courier.name });
    expect(res.body.order.dispatchedAt).not.toBeNull();
    expect(res.body.order.courierWhatsapp.url).toContain("5492644111111");
    expect(res.body.order.courierWhatsapp.message).toContain(`Pedido #${order.id}`);

    // El despacho NO es un cambio de estado.
    const fresh = await prisma.order.findUnique({ where: { id: order.id } });
    expect(fresh.status).toBe(order.status);
  });

  it("una orden Nueva no se asigna: primero hay que prepararla", async () => {
    const order = await createCounterOrder();
    const courier = await createCourier({ phone: "5492644121212" });
    const dispatch = () =>
      request(app)
        .post(`/orders/${order.id}/dispatch`)
        .set("Cookie", cookieFor(acmeAdmin))
        .send({ courierId: courier.id });

    const res = await dispatch();
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_NOT_IN_PRODUCTION");

    await OrderModel.updateOrderStatus({
      tenantId: acme.id,
      orderId: order.id,
      status: "PROCESSING",
      changedById: acmeAdmin.id,
    });
    expect((await dispatch()).status).toBe(200);
  });

  it("el mensaje dice cuánto cobrar en una orden CASH", async () => {
    const order = await createDispatchableOrder();
    const courier = await createCourier({ phone: "5492644222222" });

    const res = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courier.id });

    expect(res.body.order.courierWhatsapp.message).toContain("A cobrar");
    // formatMoney (es-AR) usa "." como separador de miles: 4500 → "4.500".
    expect(res.body.order.courierWhatsapp.message).toContain("4.500");
  });

  it("el mensaje dice que ya está pagado en una orden TRANSFER confirmada", async () => {
    const order = await createDispatchableOrder({ paymentMethod: "TRANSFER" });
    // TRANSFER/MIXED exigen la transferencia confirmada antes de poder
    // producirse (assertCanProduce, el mismo guard que reusa el despacho) —
    // sin esto el dispatch se comería un 409 TRANSFER_NOT_CONFIRMED.
    await OrderModel.confirmTransfer({
      tenantId: acme.id,
      orderId: order.id,
      confirmedById: acmeAdmin.id,
    });
    const courier = await createCourier({ phone: "5492644333333" });

    const res = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courier.id });

    expect(res.status).toBe(200);
    expect(res.body.order.courierWhatsapp.message).toContain("Ya está pagado");
  });

  it("el mensaje solo pide la parte pactada en efectivo de una orden MIXED", async () => {
    const total = acmeVariant.price;
    const order = await createDispatchableOrder({
      paymentMethod: "MIXED",
      cashAmount: total / 4,
      transferAmount: (total * 3) / 4,
    });
    await OrderModel.confirmTransfer({
      tenantId: acme.id,
      orderId: order.id,
      confirmedById: acmeAdmin.id,
    });
    const courier = await createCourier({ phone: "5492644444444" });

    const res = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courier.id });

    expect(res.status).toBe(200);
    // 1/4 del total: $1.125 en efectivo, no el total completo.
    expect(res.body.order.courierWhatsapp.message).toContain("1.125");
    expect(res.body.order.courierWhatsapp.message).not.toContain("A cobrar: $ 4.500");
  });

  it("orden PICKUP → 409 ORDER_NOT_DELIVERY", async () => {
    const order = await createDispatchableOrder({ fulfillmentMethod: "PICKUP", addressText: undefined });
    const courier = await createCourier({ phone: "5492644555555" });

    const res = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courier.id });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_NOT_DELIVERY");
  });

  it("repartidor inactivo → 409 COURIER_INACTIVE", async () => {
    const order = await createDispatchableOrder();
    const courier = await createCourier({ phone: "5492644666666", isActive: false });

    const res = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courier.id });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("COURIER_INACTIVE");
  });

  it("repartidor inexistente → 404 COURIER_NOT_FOUND", async () => {
    const order = await createDispatchableOrder();

    const res = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: 999999 });

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("COURIER_NOT_FOUND");
  });

  it("orden STORE sin revisar → 409 ORDER_NOT_REVIEWED", async () => {
    await CartModel.add({
      tenantId: acme.id,
      userId: acmeCustomer.id,
      productId: acmeProductId,
      variantId: acmeVariant.id,
    });
    const order = await OrderModel.create({
      tenantId: acme.id,
      userId: acmeCustomer.id,
      origin: "STORE",
      fulfillmentMethod: "DELIVERY",
      addressText: "Sin revisar todavía",
      paymentMethod: "CASH",
    });
    const courier = await createCourier({ phone: "5492644777777" });

    const res = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courier.id });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_NOT_REVIEWED");
  });

  it("orden COMPLETED → 409 ORDER_ALREADY_COMPLETED", async () => {
    const order = await createDispatchableOrder();
    const courier = await createCourier({ phone: "5492644888888" });

    // Se fuerza el estado directo por Prisma (no por `updateOrderStatus`): lo
    // único que le interesa a este test es el guard del despacho, no volver a
    // ejercitar el descuento de stock ni la invalidación de cache que dispara
    // COMPLETED.
    await prisma.order.update({ where: { id: order.id }, data: { status: "COMPLETED" } });

    const res = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courier.id });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ORDER_ALREADY_COMPLETED");
  });

  it("despachar dos veces al mismo repartidor es idempotente: no cambia dispatchedAt", async () => {
    const order = await createDispatchableOrder();
    const courier = await createCourier({ phone: "5492644999998" });

    const first = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courier.id });

    const second = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courier.id });

    expect(second.status).toBe(200);
    expect(second.body.order.dispatchedAt).toBe(first.body.order.dispatchedAt);
  });

  it("reasignar a OTRO repartidor pisa el sello", async () => {
    const order = await createDispatchableOrder();
    const courierA = await createCourier({ phone: "5492644999997" });
    const courierB = await createCourier({ name: "Otro", phone: "5492644999996" });

    await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courierA.id });

    const res = await request(app)
      .post(`/orders/${order.id}/dispatch`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ courierId: courierB.id });

    expect(res.status).toBe(200);
    expect(res.body.order.courier.id).toBe(courierB.id);
  });
});
