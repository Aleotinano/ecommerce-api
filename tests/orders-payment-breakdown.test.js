import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import request from "supertest";

const prisma = (await import("../shared/infra/prisma.js")).default;
const { app } = await import("../app.js");
const { OrderModel } = await import("../modules/orders/orders.service.js");
const { seedTenants, seedTenantConfig, loginAs } = await import("./helpers.js");

// El bloque de cobro de la card del panel:
//
//   Falta cobrar                            $28.300 de $28.300
//   ├ Transferencia  $18.000   [comprobante] [Confirmar]
//   └ Efectivo       $10.300    Abona con $20.000 → vuelto $9.700  [Confirmar]
//
// Todo eso sale de `payment` (modules/orders/lib/state.js) y tiene que poder pintarse
// DESDE EL LISTADO, sin una llamada por orden a `/orders/:id/payments`.

const TOTAL = 28300;
const TRANSFERENCIA = 18000;
const EFECTIVO = 10300;
const ABONA_CON = 20000;

let acme;
let variant;
let productId;
let adminId;
let cookie;

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id);

  variant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  productId = variant.productId;
  adminId = acme.users.find((u) => u.role === "ADMIN").id;

  // Precio exacto para que el total sea el de la card y los montos se lean solos.
  await prisma.productVariant.update({
    where: { id: variant.id },
    data: { price: TOTAL, stock: 500 },
  });
  await prisma.product.update({
    where: { id: productId },
    data: { price: TOTAL },
  });

  ({ cookie } = await loginAs(app, { email: "admin@acme.com" }));
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await prisma.orderPayment.deleteMany({ where: { tenantId: acme.id } });
});

/** La orden de la card: mixta, con el efectivo que el cliente dijo cómo abona. */
async function ordenMixta(overrides = {}) {
  const order = await OrderModel.create({
    tenantId: acme.id,
    origin: "ADMIN",
    items: [{ productId, variantId: variant.id, quantity: 1 }],
    fulfillmentMethod: "DELIVERY",
    addressText: "San Martín 123",
    paymentMethod: "MIXED",
    cashAmount: EFECTIVO,
    transferAmount: TRANSFERENCIA,
    cashChangeFor: ABONA_CON,
    contactName: "Carlos",
    contactPhone: "2646779473",
    ...overrides,
  });

  expect(order.total).toBe(TOTAL);
  return order;
}

/** El bloque `payment` de una orden, tal como lo recibe el panel en el tablero (GET /orders/all). */
async function paymentDelListado(orderId) {
  const res = await request(app)
    .get("/orders/all?limit=100")
    .set("Cookie", cookie)
    .set("X-Tenant-Slug", "acme");

  expect(res.status).toBe(200);
  const encontrada = res.body.orders.find((o) => o.id === orderId);
  expect(encontrada, "la orden tiene que venir en el listado").toBeTruthy();
  return encontrada.payment;
}

function confirmar(orderId, body = {}) {
  return request(app)
    .post(`/orders/${orderId}/confirm-payment`)
    .set("Cookie", cookie)
    .set("X-Tenant-Slug", "acme")
    .send(body);
}

describe("desglose de cobro por método", () => {
  it("el listado trae lo que falta por vía, sin pedir /payments", async () => {
    const order = await ordenMixta();
    const payment = await paymentDelListado(order.id);

    expect(payment.total).toBe(TOTAL);
    expect(payment.pending).toBe(TOTAL);
    expect(payment.pendingByChannel).toEqual({
      CASH: EFECTIVO,
      TRANSFER: TRANSFERENCIA,
    });
    expect(payment.settled).toBe(false);
  });

  it("el vuelto sale de lo que falta en efectivo, no de lo pactado", async () => {
    const order = await ordenMixta();
    const payment = await paymentDelListado(order.id);

    expect(payment.cash).toEqual({
      changeFor: ABONA_CON,
      change: ABONA_CON - EFECTIVO,
    });
  });

  it("sin `cashChangeFor` el bloque viene con nulls, no ausente", async () => {
    // El front no tiene que defenderse de una clave faltante para no pintar nada.
    const order = await ordenMixta({ cashChangeFor: undefined });
    const payment = await paymentDelListado(order.id);

    expect(payment.cash).toEqual({ changeFor: null, change: null });
  });

  it("confirmar SOLO el efectivo deja la transferencia esperando y sin sellar", async () => {
    const order = await ordenMixta();

    const res = await confirmar(order.id, { channel: "CASH" });
    expect(res.status).toBe(200);

    const rows = await prisma.orderPayment.findMany({ where: { orderId: order.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "PAYMENT", channel: "CASH", amount: EFECTIVO });

    const fresca = await prisma.order.findUnique({ where: { id: order.id } });
    // `DEPOSIT_PAID` es como el enum nombra "entró plata pero no toda" (ver
    // `derivePaymentStatus`): no es un sello de esta acción, es el cache del libro.
    expect(fresca.paymentStatus).toBe("DEPOSIT_PAID");
    // El sello SÍ es de esta acción, y significa "la orden quedó cobrada": no se
    // pone con la transferencia todavía en el aire.
    expect(fresca.paymentConfirmedAt).toBeNull();
    expect(fresca.paymentConfirmedById).toBeNull();

    const payment = await paymentDelListado(order.id);
    expect(payment.pendingByChannel).toEqual({ CASH: 0, TRANSFER: TRANSFERENCIA });
    expect(payment.pending).toBe(TRANSFERENCIA);
    // Ya no falta efectivo: no hay vuelto que preparar.
    expect(payment.cash.change).toBe(ABONA_CON);
  });

  it("confirmada la otra vía, la orden cierra y recién ahí se sella", async () => {
    const order = await ordenMixta();

    await confirmar(order.id, { channel: "CASH" });
    const res = await confirmar(order.id, { channel: "TRANSFER" });
    expect(res.status).toBe(200);

    const fresca = await prisma.order.findUnique({ where: { id: order.id } });
    expect(fresca.paymentStatus).toBe("PAID_IN_FULL");
    expect(fresca.paymentConfirmedById).toBe(adminId);
    expect(fresca.paymentConfirmedAt).not.toBeNull();

    const payment = await paymentDelListado(order.id);
    expect(payment.pendingByChannel).toEqual({ CASH: 0, TRANSFER: 0 });
    expect(payment.settled).toBe(true);
  });

  it("confirmar una vía que ya no debe nada no cobra la otra por el canal equivocado", async () => {
    const order = await ordenMixta();
    await confirmar(order.id, { channel: "CASH" });

    // Segunda vez sobre la misma vía: no hay nada que anotar, y sobre todo no se
    // puede anotar la transferencia pendiente como si fuera efectivo.
    const res = await confirmar(order.id, { channel: "CASH" });
    expect(res.status).toBe(200);

    const rows = await prisma.orderPayment.findMany({ where: { orderId: order.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].channel).toBe("CASH");
  });

  it("sin `channel` sigue cobrando las dos vías de una", async () => {
    const order = await ordenMixta();

    const res = await confirmar(order.id);
    expect(res.status).toBe(200);

    const rows = await prisma.orderPayment.findMany({
      where: { orderId: order.id },
      orderBy: { id: "asc" },
    });
    expect(rows.map((r) => [r.channel, r.amount])).toEqual([
      ["CASH", EFECTIVO],
      ["TRANSFER", TRANSFERENCIA],
    ]);

    const fresca = await prisma.order.findUnique({ where: { id: order.id } });
    expect(fresca.paymentStatus).toBe("PAID_IN_FULL");
    expect(fresca.paymentConfirmedAt).not.toBeNull();
  });
});

describe("guards de `cashChangeFor`", () => {
  it("no alcanza para cubrir el efectivo → CASH_CHANGE_TOO_LOW", async () => {
    // "Abono con $5.000" sobre $10.300 en efectivo no es un vuelto chico: es un
    // dato mal cargado, y el panel terminaría mostrando "vuelto $0".
    const error = await ordenMixta({ cashChangeFor: 5000 }).catch((e) => e);

    expect(error.code).toBe("CASH_CHANGE_TOO_LOW");
    expect(error.statusCode).toBe(400);
    expect(error.details).toEqual({ esperado: EFECTIVO, abonaCon: 5000 });
  });

  it("abonar justo es válido: vuelto 0", async () => {
    const order = await ordenMixta({ cashChangeFor: EFECTIVO });
    const payment = await paymentDelListado(order.id);

    expect(payment.cash).toEqual({ changeFor: EFECTIVO, change: 0 });
  });

  it("con pago solo por transferencia lo rechaza el schema", async () => {
    const res = await request(app)
      .post("/orders")
      .set("Cookie", cookie)
      .set("X-Tenant-Slug", "acme")
      .send({
        items: [{ productId, variantId: variant.id, quantity: 1 }],
        fulfillmentMethod: "PICKUP",
        paymentMethod: "TRANSFER",
        cashChangeFor: ABONA_CON,
      });

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain("cashChangeFor");
  });
});
