import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";

const prisma = (await import("../shared/infra/prisma.js")).default;
const { app } = await import("../app.js");
const { OrderModel } = await import("../modules/orders/orders.service.js");
const { CartModel } = await import("../modules/cart/cart.service.js");
const { evaluateOrder } = await import("../modules/orders/lib/state.js");
const { seedTenants, seedTenantConfig, loginAs } = await import("./helpers.js");

// Antes ("orders-auto-advance.test.js"), una orden entraba sola a PROCESSING
// en cuanto se cumplían sus condiciones. Eso se apagó: `evaluateOrder` ahora
// devuelve `nextStatus: null` siempre (modules/orders/lib/state.js), porque
// competía con la revisión POR BLOQUE del panel — si confirmar «Entrega»
// dejaba la orden sin blockers, saltaba a PROCESSING antes de poder confirmar
// «Pedido», y el segundo POST /review moría con ORDER_NOT_NEW (409).
//
// Pasar a producir es ahora una decisión humana: revisar, cobrar la seña o
// confirmar la transferencia dejan la orden en el mismo estado en que estaba
// (NEW), pero con `canProduce: true` — es el panel el que habilita "Preparar"
// y alguien lo aprieta. Este archivo prueba eso: NADA mueve `status` sola.
//
// acme lleva seña (una condición más que destrabar), shopco no.

let acme;
let shopco;
let acmeVariant;
let shopcoVariant;
let acmeAdminId;

const historyOf = (orderId) =>
  prisma.orderStatusHistory.findMany({
    where: { orderId },
    orderBy: { createdAt: "asc" },
  });

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  await seedTenantConfig(acme.id, { depositEnabled: true, depositPercentage: 50 });
  await seedTenantConfig(shopco.id, { storeName: "ShopCo" });

  acmeVariant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  shopcoVariant = await prisma.productVariant.findFirst({ where: { tenantId: shopco.id } });
  acmeAdminId = acme.users.find((u) => u.role === "ADMIN").id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

function draft(tenantId, variant, extra = {}) {
  return OrderModel.createDraft({
    tenantId,
    items: [{ productId: variant.productId, variantId: variant.id, quantity: 1 }],
    ...extra,
  });
}

describe("revisar ya no avanza la orden", () => {
  it("con los datos completos, la orden queda NEW y lista para producir", async () => {
    const order = await draft(shopco.id, shopcoVariant);
    expect(order.status).toBe("NEW");

    const reviewed = await OrderModel.reviewOrder({
      tenantId: shopco.id,
      orderId: order.id,
      reviewedById: shopco.users.find((u) => u.role === "ADMIN").id,
      fulfillment: { fulfillmentMethod: "PICKUP", paymentMethod: "CASH" },
    });

    // Antes esto era PROCESSING (avance automático). Ahora queda en el mismo
    // estado: revisar completa los datos, no decide entrar a producción.
    expect(reviewed.status).toBe("NEW");
    expect(evaluateOrder(reviewed).canProduce).toBe(true);

    // Sin avance, no hay una segunda fila de historial: solo la de creación.
    const historial = await historyOf(order.id);
    expect(historial).toHaveLength(1);
    expect(historial[0]).toMatchObject({ toStatus: "NEW", trigger: "MANUAL" });
  });

  it("si todavía falta algo, el panel ve el motivo", async () => {
    const order = await draft(shopco.id, shopcoVariant);

    // DELIVERY sin dirección: el pedido queda revisado pero no producible.
    const reviewed = await OrderModel.reviewOrder({
      tenantId: shopco.id,
      orderId: order.id,
      reviewedById: shopco.users.find((u) => u.role === "ADMIN").id,
      fulfillment: { fulfillmentMethod: "DELIVERY", paymentMethod: "CASH" },
    });

    expect(reviewed.status).toBe("NEW");

    const { cookie } = await loginAs(app, { email: "admin@shopco.com" });
    const res = await request(app).get("/orders/all").set("Cookie", cookie);

    const listed = res.body.orders.find((o) => o.id === order.id);
    expect(listed.canProduce).toBe(false);
    expect(listed.blockers.map((b) => b.code)).toContain("ADDRESS_MISSING");
  });
});

describe("confirmar un cobro ya no avanza la orden", () => {
  it("confirmar la seña deja la orden en NEW, pero ya se puede producir", async () => {
    const order = await draft(acme.id, acmeVariant);

    // Con la seña impaga, revisar no alcanza igual que antes.
    const reviewed = await OrderModel.reviewOrder({
      tenantId: acme.id,
      orderId: order.id,
      reviewedById: acmeAdminId,
      fulfillment: { fulfillmentMethod: "PICKUP", paymentMethod: "CASH" },
    });
    expect(reviewed.status).toBe("NEW");
    expect(evaluateOrder(reviewed).canProduce).toBe(false);

    const confirmed = await OrderModel.confirmDeposit({
      tenantId: acme.id,
      orderId: order.id,
      confirmedById: acmeAdminId,
    });

    // Antes esto era PROCESSING. El cobro sella `paymentStatus` igual que
    // siempre; lo que cambió es que ya no mueve `status` por sí solo.
    expect(confirmed.status).toBe("NEW");
    expect(confirmed.paymentStatus).toBe("DEPOSIT_PAID");
    expect(evaluateOrder(confirmed).canProduce).toBe(true);

    // Sin avance automático no hay fila AUTO en el historial: la última
    // sigue siendo la de creación.
    const historial = await historyOf(order.id);
    expect(historial.every((entry) => entry.trigger !== "AUTO")).toBe(true);
  });

  it("con seña, la seña alcanza: no se exige además el total transferido", async () => {
    // La regla de dinero es UNA: si el tenant cobra seña, se produce contra la
    // seña y el saldo se cobra al entregar. Antes hacían falta las dos
    // confirmaciones, y la de transferencia terminaba sellando "cobré todo"
    // cuando lo que había entrado era solo la seña.
    const order = await draft(acme.id, acmeVariant);

    await OrderModel.reviewOrder({
      tenantId: acme.id,
      orderId: order.id,
      reviewedById: acmeAdminId,
      fulfillment: { fulfillmentMethod: "PICKUP", paymentMethod: "TRANSFER" },
    });

    const confirmed = await OrderModel.confirmDeposit({
      tenantId: acme.id,
      orderId: order.id,
      confirmedById: acmeAdminId,
    });

    expect(confirmed.status).toBe("NEW");
    expect(confirmed.paymentStatus).toBe("DEPOSIT_PAID");
    expect(evaluateOrder(confirmed).canProduce).toBe(true);
  });

  it("sin seña, una orden por transferencia espera a que la transferencia entre", async () => {
    const order = await draft(shopco.id, shopcoVariant);
    const shopcoAdmin = shopco.users.find((u) => u.role === "ADMIN");

    const reviewed = await OrderModel.reviewOrder({
      tenantId: shopco.id,
      orderId: order.id,
      reviewedById: shopcoAdmin.id,
      fulfillment: { fulfillmentMethod: "PICKUP", paymentMethod: "TRANSFER" },
    });
    expect(reviewed.status).toBe("NEW");
    expect(evaluateOrder(reviewed).canProduce).toBe(false);

    const confirmed = await OrderModel.confirmTransfer({
      tenantId: shopco.id,
      orderId: order.id,
      confirmedById: shopcoAdmin.id,
    });

    expect(confirmed.status).toBe("NEW");
    // La transferencia entró completa: el pago queda saldado por el libro.
    expect(confirmed.paymentStatus).toBe("PAID_IN_FULL");
    expect(evaluateOrder(confirmed).canProduce).toBe(true);
  });

  it("confirmar el pago total tampoco mueve status, aunque la orden ya no deba nada", async () => {
    const order = await draft(acme.id, acmeVariant);

    await OrderModel.reviewOrder({
      tenantId: acme.id,
      orderId: order.id,
      reviewedById: acmeAdminId,
      fulfillment: { fulfillmentMethod: "PICKUP", paymentMethod: "CASH" },
    });
    await OrderModel.confirmDeposit({
      tenantId: acme.id,
      orderId: order.id,
      confirmedById: acmeAdminId,
    });
    const paid = await OrderModel.confirmPayment({
      tenantId: acme.id,
      orderId: order.id,
      confirmedById: acmeAdminId,
    });

    expect(paid.paymentStatus).toBe("PAID_IN_FULL");
    expect(paid.status).toBe("NEW");
    expect(evaluateOrder(paid).canProduce).toBe(true);
  });
});

describe("lo que nunca se automatizó", () => {
  it("crear no es empezar a producir: una orden ADMIN completa nace NEW", async () => {
    const customer = shopco.users.find((u) => u.role === "CUSTOMER");

    await CartModel.add({
      tenantId: shopco.id,
      userId: customer.id,
      productId: shopcoVariant.productId,
      variantId: shopcoVariant.id,
    });

    // Origen ADMIN, sin seña y con entrega y pago definidos: no le falta nada
    // para producirse. Aun así nace NEW — cargar un pedido en el mostrador
    // no significa ponerse a hacerlo, y esa decisión sigue siendo de quien
    // atiende.
    const order = await OrderModel.create({
      tenantId: shopco.id,
      userId: customer.id,
      fulfillmentMethod: "PICKUP",
      paymentMethod: "CASH",
    });

    expect(order.status).toBe("NEW");
    expect(evaluateOrder(order).canProduce).toBe(true);
  });
});

describe("las transiciones manuales siguen andando igual", () => {
  it("NEW → READY → COMPLETED de un tirón, y no se puede volver atrás", async () => {
    const order = await draft(shopco.id, shopcoVariant);
    const shopcoAdmin = shopco.users.find((u) => u.role === "ADMIN");

    await OrderModel.reviewOrder({
      tenantId: shopco.id,
      orderId: order.id,
      reviewedById: shopcoAdmin.id,
      fulfillment: { fulfillmentMethod: "PICKUP", paymentMethod: "CASH" },
    });

    const { cookie } = await loginAs(app, { email: "admin@shopco.com" });

    // La orden sigue NEW (nada la movió sola) y ya puede producirse: una
    // persona la lleva directo a READY sin pasar por PROCESSING — el destino
    // NEW→READY ya estaba permitido en ORDER_TRANSITIONS.
    const ready = await request(app)
      .patch(`/orders/${order.id}`)
      .set("Cookie", cookie)
      .send({ status: "READY", note: "Retira el sábado" });

    expect(ready.status).toBe(200);
    expect(ready.body.order.status).toBe("READY");

    const backwards = await request(app)
      .patch(`/orders/${order.id}`)
      .set("Cookie", cookie)
      .send({ status: "PROCESSING" });

    expect(backwards.status).toBe(400);
    expect(backwards.body.error.code).toBe("INVALID_STATUS_TRANSITION");

    const completed = await request(app)
      .patch(`/orders/${order.id}`)
      .set("Cookie", cookie)
      .send({ status: "COMPLETED" });

    expect(completed.status).toBe(200);
    expect(completed.body.order.status).toBe("COMPLETED");
  });

  it("el timeline no tiene ninguna fila AUTO: todo avance queda a mano", async () => {
    const order = await draft(shopco.id, shopcoVariant);
    const shopcoAdmin = shopco.users.find((u) => u.role === "ADMIN");

    await OrderModel.reviewOrder({
      tenantId: shopco.id,
      orderId: order.id,
      reviewedById: shopcoAdmin.id,
      fulfillment: { fulfillmentMethod: "PICKUP", paymentMethod: "CASH" },
    });

    const { cookie } = await loginAs(app, { email: "admin@shopco.com" });

    await request(app)
      .patch(`/orders/${order.id}`)
      .set("Cookie", cookie)
      .send({ status: "PROCESSING" });

    const res = await request(app).get(`/orders/${order.id}`).set("Cookie", cookie);

    const timeline = res.body.order.timeline;
    expect(timeline[0]).toMatchObject({ estado: "NEW", automatico: false });
    expect(timeline.at(-1)).toMatchObject({ estado: "PROCESSING", automatico: false });
    expect(timeline.every((entry) => !entry.automatico)).toBe(true);
  });
});
