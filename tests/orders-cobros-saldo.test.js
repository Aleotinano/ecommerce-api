import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import request from "supertest";

const prisma = (await import("../shared/infra/prisma.js")).default;
const { app } = await import("../app.js");
const { OrderModel } = await import("../modules/orders/orders.service.js");
const { seedTenants, seedTenantConfig, loginAs } = await import("./helpers.js");

// Cobrar se decide por lo que FALTA según el libro, no por sellos ni por el
// `paymentStatus` guardado.

const PRECIO = 1000;

let acme;
let variant;
let cookie;

beforeAll(async () => {
  ({ acme } = await seedTenants());
  variant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  await prisma.productVariant.update({
    where: { id: variant.id },
    data: { price: PRECIO, stock: 5000 },
  });
  ({ cookie } = await loginAs(app, { email: "admin@acme.com" }));
});

beforeEach(async () => {
  await seedTenantConfig(acme.id, { depositEnabled: false, depositPercentage: 50 });
});

afterAll(async () => {
  await prisma.$disconnect();
});

const crear = (overrides = {}) =>
  OrderModel.create({
    tenantId: acme.id,
    origin: "ADMIN",
    items: [{ productId: variant.productId, variantId: variant.id, quantity: 2 }],
    fulfillmentMethod: "PICKUP",
    paymentMethod: "CASH",
    contactName: "Carlos",
    ...overrides,
  });

const crearMercadoPago = async () => {
  const order = await crear();
  return prisma.order.update({
    where: { id: order.id },
    data: { paymentMethod: "MERCADOPAGO", preferenceId: `pref-${order.id}`, paymentStatus: "IN_PROCESS" },
    include: { orderItems: true },
  });
};

const post = (order, path, body = {}) =>
  request(app).post(`/orders/${order.id}/${path}`).set("Cookie", cookie).send(body);
const patch = (order, body) =>
  request(app).patch(`/orders/${order.id}`).set("Cookie", cookie).send(body);

const cantidad = (order, quantity) =>
  post(order, "review", { items: [{ id: order.orderItems[0].id, quantity }] });

const libro = async (order) =>
  (await prisma.orderPayment.findMany({ where: { orderId: order.id }, orderBy: { id: "asc" } })).map(
    (p) => [p.kind, p.channel, p.amount]
  );

describe("cambiar el total recalcula el estado de pago", () => {
  it("una orden pagada que sube deja cobrar la diferencia", async () => {
    const order = await crear();
    await post(order, "confirm-payment");

    const review = await cantidad(order, 3);
    expect(review.status).toBe(200);
    expect(review.body.order.paymentStatus).toBe("DEPOSIT_PAID");
    expect(review.body.order.payment.pending).toBe(1000);

    const cobro = await post(order, "confirm-payment");
    expect(cobro.status).toBe(200);
    expect(cobro.body.order.paymentStatus).toBe("PAID_IN_FULL");
    expect(await libro(order)).toEqual([
      ["PAYMENT", "CASH", 2000],
      ["PAYMENT", "CASH", 1000],
    ]);
  });

  it("una orden con un cobro parcial que baja hasta lo cobrado queda pagada", async () => {
    const order = await crear();
    await post(order, "payments", { kind: "PAYMENT", channel: "CASH", amount: 1000 });

    const review = await cantidad(order, 1);
    expect(review.body.order.paymentStatus).toBe("PAID_IN_FULL");
  });

  it("sin nada pendiente, confirmar de nuevo sigue siendo 409", async () => {
    const order = await crear();
    await post(order, "confirm-payment");

    const res = await post(order, "confirm-payment");
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("PAYMENT_NOT_CONFIRMABLE");
  });
});

describe("volver a cobrar después de una devolución total", () => {
  it("REFUNDED se puede cobrar otra vez", async () => {
    const order = await crear();
    await post(order, "confirm-payment");
    const devuelta = await post(order, "payments", { kind: "REFUND", channel: "CASH", amount: 2000 });
    expect(devuelta.body.order.paymentStatus).toBe("REFUNDED");

    const cobro = await post(order, "confirm-payment");
    expect(cobro.status).toBe(200);
    expect(cobro.body.order.paymentStatus).toBe("PAID_IN_FULL");
    expect(cobro.body.order.payment.paid).toBe(2000);
  });

  it.each(["confirm-payment", "confirm-transfer", "confirm-deposit"])(
    "cancelada y devuelta no se cobra por %s",
    async (accion) => {
      await seedTenantConfig(acme.id, { depositEnabled: true });
      const order = await crear({ paymentMethod: "TRANSFER" });
      await post(order, "confirm-payment");
      await post(order, "payments", { kind: "REFUND", channel: "TRANSFER", amount: 2000 });
      await patch(order, { status: "CANCELLED" });

      const res = await post(order, accion);
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe("ORDER_ALREADY_CANCELLED");
    }
  );
});

describe("transferencia en partes", () => {
  it("después de una parte se confirma el resto, y recién ahí corta", async () => {
    const order = await crear({ paymentMethod: "TRANSFER" });
    expect((await post(order, "confirm-transfer", { amount: 500 })).status).toBe(200);

    const resto = await post(order, "confirm-transfer");
    expect(resto.status).toBe(200);
    expect(resto.body.order.paymentStatus).toBe("PAID_IN_FULL");
    expect(await libro(order)).toEqual([
      ["PAYMENT", "TRANSFER", 500],
      ["PAYMENT", "TRANSFER", 1500],
    ]);

    const otra = await post(order, "confirm-transfer");
    expect(otra.status).toBe(409);
    expect(otra.body.error.code).toBe("TRANSFER_ALREADY_CONFIRMED");
  });

  it("si sube el total, se confirma la diferencia", async () => {
    const order = await crear({ paymentMethod: "TRANSFER" });
    await post(order, "confirm-transfer");
    await cantidad(order, 3);

    expect((await post(order, "confirm-transfer")).status).toBe(200);
    expect(await libro(order)).toEqual([
      ["PAYMENT", "TRANSFER", 2000],
      ["PAYMENT", "TRANSFER", 1000],
    ]);
  });

  it("lo que ya entró en efectivo no se vuelve a cobrar por transferencia", async () => {
    const order = await crear({ paymentMethod: "TRANSFER" });
    await post(order, "payments", { kind: "PAYMENT", channel: "CASH", amount: 1500 });

    const res = await post(order, "confirm-transfer");
    expect(res.status).toBe(200);
    expect(res.body.order.payment.paid).toBe(2000);
    expect(res.body.order.blockers).toEqual([]);
  });
});

describe("seña en partes", () => {
  it("confirmar la seña cobra solo lo que falta de la seña", async () => {
    await seedTenantConfig(acme.id, { depositEnabled: true, depositPercentage: 50 });
    const order = await crear({ paymentMethod: "TRANSFER" });
    expect(order.depositAmount).toBe(1000);
    await post(order, "payments", { kind: "DEPOSIT", channel: "TRANSFER", amount: 400 });

    const res = await post(order, "confirm-deposit");
    expect(res.status).toBe(200);
    expect(res.body.order.blockers).toEqual([]);
    expect(await libro(order)).toEqual([
      ["DEPOSIT", "TRANSFER", 400],
      ["DEPOSIT", "TRANSFER", 600],
    ]);

    const otra = await post(order, "confirm-deposit");
    expect(otra.status).toBe(409);
    expect(otra.body.error.code).toBe("DEPOSIT_NOT_CONFIRMABLE");
  });
});

describe("dos confirmaciones a la vez cobran una sola vez", () => {
  const aLaVez = (fn) => Promise.all([fn(), fn(), fn()]);

  it.each([
    ["confirm-payment", "CASH", {}, 2000],
    ["confirm-transfer", "TRANSFER", {}, 2000],
    ["confirm-deposit", "CASH", { depositEnabled: true }, 1000],
  ])("%s", async (accion, paymentMethod, config, cobrado) => {
    await seedTenantConfig(acme.id, config);
    const order = await crear({ paymentMethod });

    const res = await aLaVez(() => post(order, accion));

    expect(res.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await libro(order)).map(([, , monto]) => monto)).toEqual([cobrado]);
  });

  it("completar: un cobro, un cambio de estado y el stock una vez", async () => {
    const order = await crear();
    const antes = await prisma.productVariant.findUnique({ where: { id: variant.id } });

    const res = await aLaVez(() => patch(order, { status: "COMPLETED" }));

    expect(res.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(await libro(order)).toEqual([["PAYMENT", "CASH", 2000]]);
    expect(
      await prisma.orderStatusHistory.count({ where: { orderId: order.id, toStatus: "COMPLETED" } })
    ).toBe(1);
    const despues = await prisma.productVariant.findUnique({ where: { id: variant.id } });
    expect(antes.stock - despues.stock).toBe(2);
  });

  it("completar y confirmar el cobro", async () => {
    const order = await crear();
    await Promise.all([patch(order, { status: "COMPLETED" }), post(order, "confirm-payment")]);
    expect(await libro(order)).toEqual([["PAYMENT", "CASH", 2000]]);
  });

  it("el mismo aviso de Mercado Pago", async () => {
    const order = await crearMercadoPago();
    await aLaVez(() =>
      OrderModel.registerPayment({
        tenantId: acme.id,
        orderId: order.id,
        kind: "PAYMENT",
        channel: "GATEWAY",
        amount: 2000,
        note: "Mercado Pago 123",
        allowCancelled: true,
      })
    );
    expect(await libro(order)).toEqual([["PAYMENT", "GATEWAY", 2000]]);
  });
});

describe("PATCH status COMPLETED con channel", () => {
  it("sin channel, una de Mercado Pago impaga sigue pidiéndolo", async () => {
    const res = await patch(await crearMercadoPago(), { status: "COMPLETED" });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("PAYMENT_CHANNEL_REQUIRED");
  });

  it.each(["CASH", "TRANSFER"])("completa una de Mercado Pago impaga cobrada por %s", async (channel) => {
    const order = await crearMercadoPago();
    const res = await patch(order, { status: "COMPLETED", channel });

    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ status: "COMPLETED", paymentStatus: "PAID_IN_FULL" });
    expect(await libro(order)).toEqual([["PAYMENT", channel, 2000]]);
  });

  it("pactó transferencia y pagó en efectivo al recibir", async () => {
    const order = await crear({ paymentMethod: "TRANSFER" });
    const res = await patch(order, { status: "COMPLETED", channel: "CASH" });

    expect(res.status).toBe(200);
    expect(await libro(order)).toEqual([["PAYMENT", "CASH", 2000]]);
  });

  it("saldo por transferencia de una orden con seña", async () => {
    await seedTenantConfig(acme.id, { depositEnabled: true, depositPercentage: 50 });
    const order = await crear({ paymentMethod: "TRANSFER" });
    await post(order, "confirm-deposit");
    await patch(order, { status: "PROCESSING" });

    const sinCanal = await patch(order, { status: "COMPLETED" });
    expect(sinCanal.body.error.code).toBe("TRANSFER_NOT_CONFIRMED");

    const res = await patch(order, { status: "COMPLETED", channel: "TRANSFER" });
    expect(res.status).toBe(200);
    expect(await libro(order)).toEqual([
      ["DEPOSIT", "TRANSFER", 1000],
      ["PAYMENT", "TRANSFER", 1000],
    ]);
    const fresca = await prisma.order.findUnique({ where: { id: order.id } });
    expect(fresca.transferConfirmedAt).not.toBeNull();
  });

  it("en un mixto, todo lo que falta entra por el canal indicado", async () => {
    const order = await crear({ paymentMethod: "MIXED", cashAmount: 500, transferAmount: 1500 });
    const res = await patch(order, { status: "COMPLETED", channel: "CASH" });

    expect(res.status).toBe(200);
    expect(await libro(order)).toEqual([["PAYMENT", "CASH", 2000]]);
  });

  it("ya pagada, el channel no cobra de más", async () => {
    const order = await crear();
    await post(order, "confirm-payment");
    expect((await patch(order, { status: "COMPLETED", channel: "TRANSFER" })).status).toBe(200);
    expect(await libro(order)).toEqual([["PAYMENT", "CASH", 2000]]);
  });

  it("solo vale al completar", async () => {
    const order = await crear();
    const res = await patch(order, { status: "PROCESSING", channel: "CASH" });
    expect(res.status).toBe(400);
  });
});
