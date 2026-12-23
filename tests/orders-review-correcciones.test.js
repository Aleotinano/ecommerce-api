import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import request from "supertest";

const prisma = (await import("../shared/infra/prisma.js")).default;
const { app } = await import("../app.js");
const { OrderModel } = await import("../modules/orders/orders.service.js");
const { seedTenants, seedTenantConfig, loginAs } = await import("./helpers.js");

const PRECIO = 1000;
const IMG = "https://img.test/remera.jpg";
const LINK_VIEJO = "https://maps.app.goo.gl/viejo";

let acme;
let variant;
let cookie;

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id);
  variant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  ({ cookie } = await loginAs(app, { email: "admin@acme.com" }));
});

beforeEach(async () => {
  await prisma.productVariant.update({
    where: { id: variant.id },
    data: { price: PRECIO, stock: 5000, img: IMG },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

const crear = (overrides = {}) =>
  OrderModel.create({
    tenantId: acme.id,
    origin: "ADMIN",
    items: [{ productId: variant.productId, variantId: variant.id, quantity: 10 }],
    fulfillmentMethod: "PICKUP",
    paymentMethod: "CASH",
    contactName: "Carlos",
    ...overrides,
  });

const mixta = (overrides = {}) =>
  crear({ paymentMethod: "MIXED", cashAmount: 4000, transferAmount: 6000, ...overrides });

const conUbicacion = () =>
  crear({
    fulfillmentMethod: "DELIVERY",
    addressText: "San Martín 123",
    addressLat: -31.5,
    addressLng: -68.5,
    addressMapsUrl: LINK_VIEJO,
  });

const review = (order, body) =>
  request(app).post(`/orders/${order.id}/review`).set("Cookie", cookie).send(body);
const cantidad = (order, quantity) => ({ items: [{ id: order.orderItems[0].id, quantity }] });

describe("ubicación", () => {
  it("cambiar la dirección borra las coordenadas y el link viejos", async () => {
    const res = await review(await conUbicacion(), { addressText: "Belgrano 900" });

    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({
      addressText: "Belgrano 900",
      addressLat: null,
      addressLng: null,
      addressMapsUrl: null,
    });
  });

  it("si vienen coordenadas nuevas, quedan esas y se va el link viejo", async () => {
    const res = await review(await conUbicacion(), {
      addressText: "Belgrano 900",
      addressLat: -31.6,
      addressLng: -68.6,
    });
    expect(res.body.order).toMatchObject({ addressLat: -31.6, addressLng: -68.6, addressMapsUrl: null });
  });

  it("mover solo el punto del mapa también borra el link viejo", async () => {
    const res = await review(await conUbicacion(), { addressLat: -31.6, addressLng: -68.6 });
    expect(res.body.order).toMatchObject({
      addressText: "San Martín 123",
      addressLat: -31.6,
      addressMapsUrl: null,
    });
  });

  it("un link nuevo trae sus coordenadas, o borra las viejas si no las tiene", async () => {
    const largo = await review(await conUbicacion(), {
      addressMapsUrl: "https://www.google.com/maps?q=-31.7,-68.7",
    });
    expect(largo.body.order).toMatchObject({ addressLat: -31.7, addressLng: -68.7 });

    const corto = await review(await conUbicacion(), { addressMapsUrl: "https://maps.app.goo.gl/nuevo" });
    expect(corto.body.order).toMatchObject({
      addressMapsUrl: "https://maps.app.goo.gl/nuevo",
      addressLat: null,
      addressLng: null,
    });
  });

  it("null es «sin ubicación», no 0,0", async () => {
    const res = await review(await conUbicacion(), { addressLat: null, addressLng: null });
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({
      addressText: "San Martín 123",
      addressLat: null,
      addressLng: null,
      addressMapsUrl: LINK_VIEJO,
    });
  });

  it("repetir la misma dirección no toca la ubicación", async () => {
    const res = await review(await conUbicacion(), { addressText: "San Martín 123" });
    expect(res.body.order).toMatchObject({
      addressLat: -31.5,
      addressLng: -68.5,
      addressMapsUrl: LINK_VIEJO,
    });
  });
});

describe("pago mixto sin desglose nuevo", () => {
  it("si sube, la transferencia queda y la diferencia va al efectivo", async () => {
    const order = await mixta();
    const res = await review(order, cantidad(order, 12));
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ total: 12000, transferAmount: 6000, cashAmount: 6000 });
  });

  it("vale también para el envío", async () => {
    const order = await mixta({ fulfillmentMethod: "DELIVERY", addressText: "San Martín 123" });
    const res = await review(order, { deliveryFee: 700 });
    expect(res.body.order).toMatchObject({ total: 10700, transferAmount: 6000, cashAmount: 4700 });
  });

  it.each([6, 3])("sin efectivo que cobrar (%i unidades) pasa a transferencia", async (unidades) => {
    const order = await mixta({ cashChangeFor: 5000 });
    const res = await review(order, cantidad(order, unidades));
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({
      total: unidades * PRECIO,
      paymentMethod: "TRANSFER",
      cashAmount: null,
      transferAmount: null,
      cashChangeFor: null,
    });
    expect(res.body.order.payment.pendingByChannel).toEqual({ CASH: 0, TRANSFER: unidades * PRECIO });
  });

  it("si el desglose viene, tiene que sumar", async () => {
    const order = await mixta();
    const res = await review(order, { ...cantidad(order, 12), cashAmount: 4000, transferAmount: 6000 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("PAYMENT_AMOUNTS_MISMATCH");
  });

  it("lo que falta por vía nunca suma más que lo que falta", async () => {
    const order = await mixta();
    await request(app)
      .post(`/orders/${order.id}/confirm-payment`)
      .set("Cookie", cookie)
      .send({ channel: "CASH" });

    // Total 7000 con 4000 ya cobrados en efectivo: faltan 3000, no los 6000 pactados.
    const res = await review(order, cantidad(order, 7));
    expect(res.body.order.payment).toMatchObject({
      pending: 3000,
      pendingByChannel: { CASH: 0, TRANSFER: 3000 },
    });

    const cobro = await request(app)
      .post(`/orders/${order.id}/confirm-payment`)
      .set("Cookie", cookie)
      .send({});
    expect(cobro.body.order.payment.paid).toBe(7000);
  });
});

describe("precio al editar cantidades", () => {
  const catalogo = (price) =>
    prisma.productVariant.update({ where: { id: variant.id }, data: { price } });

  const conPromo = async (fn, discountPercentage = 20) => {
    const promo = await prisma.discount.create({
      data: {
        tenantId: acme.id,
        name: "Por cantidad",
        isActive: true,
        tiers: { create: [{ tenantId: acme.id, minQty: 10, discountPercentage }] },
        products: { create: [{ tenantId: acme.id, productId: variant.productId }] },
      },
    });
    try {
      await fn(promo);
    } finally {
      await prisma.discountProduct.deleteMany({ where: { discountId: promo.id } });
      await prisma.discountTier.deleteMany({ where: { discountId: promo.id } });
      await prisma.discount.delete({ where: { id: promo.id } });
    }
  };

  it("vale el precio de la compra, no el actual", async () => {
    const order = await crear();
    await catalogo(1500);
    expect((await review(order, cantidad(order, 12))).body.order.total).toBe(12000);
    expect((await review(order, cantidad(order, 4))).body.order.total).toBe(4000);
  });

  it("si baja de la cantidad mínima, pierde la promo sobre el precio de la compra", () =>
    conPromo(async () => {
      const order = await crear();
      expect(order.total).toBe(8000);
      await catalogo(1500);

      expect((await review(order, cantidad(order, 5))).body.order.total).toBe(5000);
      // Y si vuelve a subir, la recupera.
      expect((await review(order, cantidad(order, 10))).body.order.total).toBe(8000);
    }));

  it("si la cantidad no cambia, tampoco el precio, aunque la promo ya no esté", () =>
    conPromo(async (promo) => {
      const order = await crear();
      await prisma.discount.update({ where: { id: promo.id }, data: { isActive: false } });

      expect((await review(order, cantidad(order, 10))).body.order.total).toBe(8000);
      // Llevar más no puede encarecer la unidad.
      expect((await review(order, cantidad(order, 11))).body.order.total).toBe(8800);
    }));

  it("la promo cuenta todas las líneas del mismo producto", () =>
    conPromo(async () => {
      const linea = (quantity, note) => ({
        productId: variant.productId,
        variantId: variant.id,
        quantity,
        note,
      });
      const order = await crear({ items: [linea(6, "a"), linea(4, "b")] });
      expect(order.total).toBe(8000);

      const res = await review(order, cantidad(order, 5));
      expect(res.body.order.total).toBe(9000);
      expect(res.body.order.productos.map((p) => p.precio)).toEqual([1000, 1000]);
    }));

  it("una orden anterior a este dato conserva el precio que tenía", async () => {
    const order = await crear();
    await prisma.orderItem.updateMany({ where: { orderId: order.id }, data: { originalPrice: null } });
    await catalogo(1500);
    expect((await review(order, cantidad(order, 5))).body.order.total).toBe(5000);
  });
});

describe("con cuánto paga", () => {
  it("se guarda, y null lo borra", async () => {
    const order = await crear();
    const res = await review(order, { cashChangeFor: 12000 });
    expect(res.status).toBe(200);
    expect(res.body.order.payment.cash).toEqual({ changeFor: 12000, change: 2000 });

    const borrado = await review(order, { cashChangeFor: null });
    expect(borrado.body.order.cashChangeFor).toBeNull();
  });

  it("tiene que alcanzar para el efectivo del pedido ya corregido", async () => {
    const order = await crear();
    const res = await review(order, { ...cantidad(order, 13), cashChangeFor: 12000 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({
      code: "CASH_CHANGE_TOO_LOW",
      details: { esperado: 13000, abonaCon: 12000 },
    });
  });

  it("si el total sube y el monto anterior ya no alcanza, se borra", async () => {
    const order = await crear({ cashChangeFor: 12000 });
    const alcanza = await review(order, cantidad(order, 11));
    expect(alcanza.body.order.cashChangeFor).toBe(12000);

    const noAlcanza = await review(order, cantidad(order, 13));
    expect(noAlcanza.status).toBe(200);
    expect(noAlcanza.body.order.cashChangeFor).toBeNull();
  });

  it("se limpia al pasar a transferencia, y ahí no se acepta", async () => {
    const order = await crear({ cashChangeFor: 12000 });
    const res = await review(order, { paymentMethod: "TRANSFER" });
    expect(res.body.order.cashChangeFor).toBeNull();

    const rechazo = await review(order, { cashChangeFor: 12000 });
    expect(rechazo.status).toBe(400);
    expect(rechazo.body.error.code).toBe("CASH_CHANGE_NOT_APPLICABLE");
  });
});

it("la respuesta trae la imagen de cada producto", async () => {
  const res = await review(await crear(), {});
  expect(res.body.order.productos[0].image).toBe(IMG);
});
