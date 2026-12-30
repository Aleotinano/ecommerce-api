import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { OrderModel } from "../modules/orders/orders.service.js";
import { CartModel } from "../modules/cart/cart.service.js";
import { paymentSummary, pendingByChannel } from "../modules/orders/lib/state.js";
import { seedTenants, seedTenantConfig, bearerFor } from "./helpers.js";

let acme;
let acmeVariant;
let acmeProductId;
let acmeCustomer;
let acmeAdminId;
let acmeCustomerBearer;

// El local. NEARBY queda a 1,8 km y FURTHER a 8, que ya paga el extra; FAR_AWAY, más allá
// de la distancia máxima.
const ORIGIN = { lat: -34.6083, lng: -58.3712 };
const NEARBY = { lat: -34.6083 - 1.8 / 111, lng: -58.3712 };
const FURTHER = { lat: -34.6083 - 8 / 111, lng: -58.3712 };
const FAR_AWAY = { lat: -35.5, lng: -58.3712 };

const ITEM_PRICE = 4500; // acmeVariant.price (fixture, ver tests/helpers.js)
const NEARBY_FEE = 1500;
const FURTHER_FEE = 2300; // 1500 + 800 de extra

// Limpia primero: varios tests de este archivo esperan que la creación
// FALLE antes de vaciar el carrito (assertDeliveryCoords corta antes de la
// tx, o la tx hace rollback), y sin este reset el carrito arrastra items de
// intentos anteriores y descuadra el total del test siguiente.
async function addToCart() {
  // `CartModel.clear` tira EMPTY_CART si todavía no existe el carrito (el
  // primer llamado de la suite) — se limpia directo por Prisma, que no le
  // exige que haya nada para borrar.
  await prisma.cartItem.deleteMany({
    where: { cart: { tenantId: acme.id, userId: acmeCustomer.id } },
  });
  await CartModel.add({
    tenantId: acme.id,
    userId: acmeCustomer.id,
    productId: acmeProductId,
    variantId: acmeVariant.id,
  });
}

const enableDeliveryPricing = () =>
  seedTenantConfig(acme.id, {
    deliveryPricingEnabled: true,
    deliveryOriginLat: ORIGIN.lat,
    deliveryOriginLng: ORIGIN.lng,
    deliveryBasePrice: NEARBY_FEE,
    deliveryFarKm: 5,
    deliveryFarExtra: 800,
    deliveryMaxKm: 20,
    deliveryFreeFrom: null,
    socialWhatsapp: "+54 9 11 5555-1234",
  });

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await enableDeliveryPricing();

  acmeVariant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  acmeProductId = acmeVariant.productId;
  acmeCustomer = acme.users.find((u) => u.role === "CUSTOMER");
  acmeAdminId = acme.users.find((u) => u.role === "ADMIN").id;
  acmeCustomerBearer = bearerFor(acmeCustomer);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("checkout STORE con envío por distancia", () => {
  it("DELIVERY con coordenadas → total = mercadería + envío, deliveryFee expuesto", async () => {
    await addToCart();
    const order = await OrderModel.create({
      tenantId: acme.id,
      userId: acmeCustomer.id,
      origin: "STORE",
      fulfillmentMethod: "DELIVERY",
      addressText: "Cerca del local",
      addressLat: NEARBY.lat,
      addressLng: NEARBY.lng,
      paymentMethod: "CASH",
    });

    expect(order.deliveryFee).toBe(NEARBY_FEE);
    expect(order.total).toBe(ITEM_PRICE + NEARBY_FEE);
  });

  it("el mensaje de WhatsApp del 201 trae el envío cobrado", async () => {
    await addToCart();
    const res = await request(app)
      .post("/store/orders")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", acmeCustomerBearer)
      .send({
        fulfillmentMethod: "DELIVERY",
        addressText: "Cerca del local",
        addressLat: NEARBY.lat,
        addressLng: NEARBY.lng,
        paymentMethod: "CASH",
      });

    expect(res.status).toBe(201);
    expect(res.body.whatsapp.message).toMatch(/\nEnvío: \$\s1\.500\nTotal: \$\s6\.000\n/);
  });

  it("DELIVERY sin coordenadas (solo addressText), tenant con cobro → 400 DELIVERY_COORDS_REQUIRED", async () => {
    await addToCart();
    const res = await request(app)
      .post("/store/orders")
      .set("X-Tenant-Slug", "acme")
      .set("Authorization", acmeCustomerBearer)
      .send({
        fulfillmentMethod: "DELIVERY",
        addressText: "Calle Falsa 123",
        paymentMethod: "CASH",
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("DELIVERY_COORDS_REQUIRED");
  });

  it("PICKUP sin coordenadas → 201, deliveryFee null", async () => {
    await addToCart();
    const order = await OrderModel.create({
      tenantId: acme.id,
      userId: acmeCustomer.id,
      origin: "STORE",
      fulfillmentMethod: "PICKUP",
      paymentMethod: "CASH",
    });

    expect(order.deliveryFee).toBeNull();
    expect(order.total).toBe(ITEM_PRICE);
  });

  it("dirección fuera de zona → 400 OUT_OF_DELIVERY_RANGE, sugiere PICKUP", async () => {
    await addToCart();
    await expect(
      OrderModel.create({
        tenantId: acme.id,
        userId: acmeCustomer.id,
        origin: "STORE",
        fulfillmentMethod: "DELIVERY",
        addressText: "Muy lejos",
        addressLat: FAR_AWAY.lat,
        addressLng: FAR_AWAY.lng,
        paymentMethod: "CASH",
      })
    ).rejects.toMatchObject({
      code: "OUT_OF_DELIVERY_RANGE",
      details: expect.objectContaining({ suggest: "PICKUP" }),
    });
  });
});

describe("mostrador (ADMIN) y bot: exentos de mandar coordenadas", () => {
  it("venta de mostrador DELIVERY sin coords → 201 con deliveryFee null", async () => {
    const order = await OrderModel.create({
      tenantId: acme.id,
      // Con owner (userId) el checkout no exige teléfono de contacto — es el
      // mismo criterio que usa el resto de la suite para ventas de mostrador
      // (ver tests/orders-counter-items.test.js).
      userId: acmeAdminId,
      items: [{ productId: acmeProductId, variantId: acmeVariant.id, quantity: 1 }],
      origin: "ADMIN",
      fulfillmentMethod: "DELIVERY",
      addressText: "Lo anota el mostrador",
      paymentMethod: "CASH",
      contactName: "Cliente de mostrador",
    });

    expect(order.deliveryFee).toBeNull();
    expect(order.total).toBe(ITEM_PRICE);
  });
});

describe("el envío entra a los invariantes de pago", () => {
  it("MIXED cuyo desglose suma solo la mercadería → PAYMENT_AMOUNTS_MISMATCH", async () => {
    await addToCart();
    await expect(
      OrderModel.create({
        tenantId: acme.id,
        userId: acmeCustomer.id,
        origin: "STORE",
        fulfillmentMethod: "DELIVERY",
        addressText: "Cerca",
        addressLat: NEARBY.lat,
        addressLng: NEARBY.lng,
        paymentMethod: "MIXED",
        cashAmount: ITEM_PRICE / 2,
        transferAmount: ITEM_PRICE / 2,
      })
    ).rejects.toMatchObject({ code: "PAYMENT_AMOUNTS_MISMATCH" });
  });

  it("MIXED cuyo desglose suma mercadería + envío → 201", async () => {
    await addToCart();
    const total = ITEM_PRICE + NEARBY_FEE;
    const order = await OrderModel.create({
      tenantId: acme.id,
      userId: acmeCustomer.id,
      origin: "STORE",
      fulfillmentMethod: "DELIVERY",
      addressText: "Cerca",
      addressLat: NEARBY.lat,
      addressLng: NEARBY.lng,
      paymentMethod: "MIXED",
      cashAmount: total / 2,
      transferAmount: total / 2,
    });

    expect(order.total).toBe(total);
  });

  it("cashChangeFor que alcanza para la mercadería pero no para el envío → CASH_CHANGE_TOO_LOW", async () => {
    await addToCart();
    await expect(
      OrderModel.create({
        tenantId: acme.id,
        userId: acmeCustomer.id,
        origin: "STORE",
        fulfillmentMethod: "DELIVERY",
        addressText: "Cerca",
        addressLat: NEARBY.lat,
        addressLng: NEARBY.lng,
        paymentMethod: "CASH",
        cashChangeFor: ITEM_PRICE, // cubre mercadería, no el envío
      })
    ).rejects.toMatchObject({ code: "CASH_CHANGE_TOO_LOW" });
  });
});

describe("seña sobre el total con envío", () => {
  it("depositAmount se calcula sobre mercadería + envío", async () => {
    await seedTenantConfig(acme.id, { depositEnabled: true, depositPercentage: 50 });
    await addToCart();

    const order = await OrderModel.create({
      tenantId: acme.id,
      userId: acmeCustomer.id,
      origin: "STORE",
      fulfillmentMethod: "DELIVERY",
      addressText: "Cerca",
      addressLat: NEARBY.lat,
      addressLng: NEARBY.lng,
      paymentMethod: "CASH",
    });

    const total = ITEM_PRICE + NEARBY_FEE;
    expect(order.total).toBe(total);
    expect(order.depositAmount).toBe(total * 0.5);

    await seedTenantConfig(acme.id, { depositEnabled: false });
  });
});

describe("review: el envío se toca solo si algo del envío se tocó", () => {
  it("revisar cantidades sin tocar entrega → deliveryFee y dirección quedan igual, total se recompone", async () => {
    await addToCart();
    const order = await OrderModel.create({
      tenantId: acme.id,
      userId: acmeCustomer.id,
      origin: "STORE",
      fulfillmentMethod: "DELIVERY",
      addressText: "Cerca",
      addressLat: NEARBY.lat,
      addressLng: NEARBY.lng,
      paymentMethod: "CASH",
    });
    expect(order.deliveryFee).toBe(NEARBY_FEE);

    const [item] = order.orderItems;
    const reviewed = await OrderModel.reviewOrder({
      tenantId: acme.id,
      orderId: order.id,
      reviewedById: acmeAdminId,
      items: [{ id: item.id, quantity: 2 }],
    });

    // El envío NO se recalculó (la dirección no se tocó): sigue siendo el
    // mismo, y el total nuevo es mercadería x2 + ESE mismo envío.
    expect(reviewed.deliveryFee).toBe(NEARBY_FEE);
    expect(reviewed.total).toBe(ITEM_PRICE * 2 + NEARBY_FEE);
  });

  it("admin carga deliveryFee a mano (mostrador) → se respeta y se suma al total", async () => {
    const order = await OrderModel.create({
      tenantId: acme.id,
      // Con owner (userId) el checkout no exige teléfono de contacto — es el
      // mismo criterio que usa el resto de la suite para ventas de mostrador
      // (ver tests/orders-counter-items.test.js).
      userId: acmeAdminId,
      items: [{ productId: acmeProductId, variantId: acmeVariant.id, quantity: 1 }],
      origin: "ADMIN",
      fulfillmentMethod: "DELIVERY",
      addressText: "Lo anota el mostrador",
      paymentMethod: "CASH",
      contactName: "Cliente de mostrador",
    });
    expect(order.deliveryFee).toBeNull();

    const reviewed = await OrderModel.reviewOrder({
      tenantId: acme.id,
      orderId: order.id,
      reviewedById: acmeAdminId,
      fulfillment: { deliveryFee: 2000 },
    });

    expect(reviewed.deliveryFee).toBe(2000);
    expect(reviewed.total).toBe(ITEM_PRICE + 2000);
  });

  it("pasar de DELIVERY a PICKUP en la revisión limpia el deliveryFee", async () => {
    await addToCart();
    const order = await OrderModel.create({
      tenantId: acme.id,
      userId: acmeCustomer.id,
      origin: "STORE",
      fulfillmentMethod: "DELIVERY",
      addressText: "Cerca",
      addressLat: NEARBY.lat,
      addressLng: NEARBY.lng,
      paymentMethod: "CASH",
    });
    expect(order.deliveryFee).toBe(NEARBY_FEE);

    const reviewed = await OrderModel.reviewOrder({
      tenantId: acme.id,
      orderId: order.id,
      reviewedById: acmeAdminId,
      fulfillment: { fulfillmentMethod: "PICKUP" },
    });

    expect(reviewed.deliveryFee).toBeNull();
    expect(reviewed.total).toBe(ITEM_PRICE);
  });

  it("cambiar la dirección re-cotiza solo si el tenant cobra envío por distancia", async () => {
    await addToCart();
    const order = await OrderModel.create({
      tenantId: acme.id,
      userId: acmeCustomer.id,
      origin: "STORE",
      fulfillmentMethod: "DELIVERY",
      addressText: "Cerca",
      addressLat: NEARBY.lat,
      addressLng: NEARBY.lng,
      paymentMethod: "CASH",
    });
    expect(order.deliveryFee).toBe(NEARBY_FEE);

    // El review recotiza solo, sin que el admin tenga que cargar el monto a mano.
    const reviewed = await OrderModel.reviewOrder({
      tenantId: acme.id,
      orderId: order.id,
      reviewedById: acmeAdminId,
      fulfillment: { addressLat: FURTHER.lat, addressLng: FURTHER.lng },
    });

    expect(reviewed.deliveryFee).toBe(FURTHER_FEE);
    expect(reviewed.total).toBe(ITEM_PRICE + FURTHER_FEE);
  });
});

describe("el envío entra al arqueo", () => {
  it("lo que falta cobrar en efectivo incluye el envío, y el libro de cobros lo salda al total completo", async () => {
    const order = await OrderModel.create({
      tenantId: acme.id,
      // Con owner (userId) el checkout no exige teléfono de contacto — es el
      // mismo criterio que usa el resto de la suite para ventas de mostrador
      // (ver tests/orders-counter-items.test.js).
      userId: acmeAdminId,
      items: [{ productId: acmeProductId, variantId: acmeVariant.id, quantity: 1 }],
      origin: "ADMIN",
      fulfillmentMethod: "DELIVERY",
      addressText: "Local",
      addressLat: NEARBY.lat,
      addressLng: NEARBY.lng,
      paymentMethod: "CASH",
      contactName: "Cliente de mostrador",
    });
    const total = ITEM_PRICE + NEARBY_FEE;
    expect(order.total).toBe(total);

    // Lo que el motor de caja espera cobrar por CASH ya incluye el envío —
    // sin esto, el repartidor cobraría de menos y el arqueo no cerraría.
    expect(pendingByChannel(order).CASH).toBe(total);

    const paid = await OrderModel.registerPayment({
      tenantId: acme.id,
      orderId: order.id,
      kind: "PAYMENT",
      channel: "CASH",
      amount: total,
      actorId: acmeAdminId,
    });

    const summary = paymentSummary(paid, paid.payments);
    expect(summary.paid).toBe(total);
    expect(summary.settled).toBe(true);
  });
});
