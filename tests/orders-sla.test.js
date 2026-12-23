import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";

const prisma = (await import("../shared/infra/prisma.js")).default;
const { app } = await import("../app.js");
const { seedTenants, loginAs } = await import("./helpers.js");

// `statusChangedAt` en el listado del backoffice: desde cuándo la orden está en el
// estado en el que está. Es el reloj del semáforo del tablero (`orderSlaTargets` en
// la config del tenant), y existe porque ninguno de los dos timestamps que ya había
// sirve — `createdAt` es la edad TOTAL de la orden y `updatedAt` lo corre cualquier
// edición administrativa.

let acme;
let variant;
let cookie;

/**
 * Orden lista para producir (PICKUP + CASH: sin blockers de dirección ni de
 * transferencia), con su fila de historial de creación, igual que la que escribe
 * `OrderModel.create`. `createdAt` es parametrizable: el caso que motivó todo esto
 * es justamente el de una orden VIEJA recién movida de columna.
 */
async function seedOrder({ createdAt = new Date() } = {}) {
  return prisma.order.create({
    data: {
      tenantId: acme.id,
      status: "NEW",
      total: variant.price,
      createdAt,
      fulfillmentMethod: "PICKUP",
      paymentMethod: "CASH",
      orderItems: {
        create: [
          {
            productId: variant.productId,
            variantId: variant.id,
            quantity: 1,
            price: variant.price,
          },
        ],
      },
      statusHistory: {
        create: [{ toStatus: "NEW", note: "Pedido creado", createdAt }],
      },
    },
  });
}

/** La fila del listado del backoffice para una orden puntual. */
async function rowFor(orderId) {
  const res = await request(app)
    .get("/orders/all?limit=100")
    .set("Cookie", cookie);

  expect(res.status).toBe(200);
  return res.body.orders.find((order) => order.id === orderId);
}

beforeAll(async () => {
  ({ acme } = await seedTenants());

  variant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });

  ({ cookie } = await loginAs(app, { email: "admin@acme.com" }));
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("GET /orders/all - statusChangedAt", () => {
  it("una orden recién creada lo tiene igual a su createdAt", async () => {
    const order = await seedOrder();

    const row = await rowFor(order.id);

    expect(row.statusChangedAt).toBeDefined();
    expect(new Date(row.statusChangedAt).getTime()).toBe(
      new Date(row.createdAt).getTime()
    );
  });

  it("mover la orden lo corre, y coincide con la última entrada del timeline", async () => {
    const order = await seedOrder();

    const patch = await request(app)
      .patch(`/orders/${order.id}`)
      .set("Cookie", cookie)
      .send({ status: "PROCESSING" });
    expect(patch.status).toBe(200);

    const row = await rowFor(order.id);
    expect(row.status).toBe("PROCESSING");
    expect(patch.body.order.statusChangedAt).toBe(row.statusChangedAt);
    expect(new Date(row.statusChangedAt).getTime()).toBeGreaterThan(
      new Date(row.createdAt).getTime()
    );

    // La misma fecha que la última entrada del timeline del detalle: el listado
    // manda el timestamp, no el timeline entero, pero tiene que ser el mismo dato.
    const detail = await request(app)
      .get(`/orders/${order.id}`)
      .set("Cookie", cookie);
    const ultima = detail.body.order.timeline.at(-1);

    expect(ultima.estado).toBe("PROCESSING");
    expect(new Date(row.statusChangedAt).getTime()).toBe(
      new Date(ultima.fecha).getTime()
    );
  });

  it("una orden VIEJA recién movida no arrastra la edad del pedido", async () => {
    // El caso que motivó el campo: con `createdAt` el tablero pintaba de rojo todo
    // lo que entró temprano apenas lo mueven de columna, que es exactamente al
    // revés de lo que hay que mostrar.
    const ayer = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const order = await seedOrder({ createdAt: ayer });

    await request(app)
      .patch(`/orders/${order.id}`)
      .set("Cookie", cookie)
      .send({ status: "PROCESSING" });

    const row = await rowFor(order.id);

    const edadEnEstado = Date.now() - new Date(row.statusChangedAt).getTime();
    const edadTotal = Date.now() - new Date(row.createdAt).getTime();

    expect(edadEnEstado).toBeLessThan(60_000);
    expect(edadTotal).toBeGreaterThan(23 * 60 * 60 * 1000);
  });

  it("una edición administrativa mueve updatedAt pero NO statusChangedAt", async () => {
    // El otro timestamp que no servía: confirmar una transferencia o cargar un
    // comprobante corre `updatedAt`, y con eso un trámite de dinero le reseteaba el
    // reloj de producción a una orden que hace rato que espera. Se simula con un
    // update directo porque lo que se afirma es la propiedad, no el endpoint: nada
    // que no escriba `status` puede tocar `statusChangedAt`.
    const order = await seedOrder();

    const antes = await rowFor(order.id);

    await prisma.order.update({
      where: { id: order.id },
      data: { paymentNote: "transfiere 5000, resto efectivo" },
    });

    const despues = await rowFor(order.id);

    expect(new Date(despues.updatedAt).getTime()).toBeGreaterThan(
      new Date(antes.updatedAt).getTime()
    );
    expect(despues.statusChangedAt).toBe(antes.statusChangedAt);
  });
});
