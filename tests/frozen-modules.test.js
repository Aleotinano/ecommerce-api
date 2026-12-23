import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import request from "supertest";

// Caja y despacho congelados para el MVP (tarea 8 de AUDIT). El resto de la suite
// corre con CASH_DELIVERY_MODULES=true (.env.test) para seguir cubriendo esos
// módulos; acá se apaga, que es como corre producción. `DEFAULTS` se arma al cargar
// config.js, así que todo se importa después de pisar la env.
let app;
let prisma;
let acme;
let adminCookie;
let order;

beforeAll(async () => {
  vi.stubEnv("CASH_DELIVERY_MODULES", "false");
  vi.resetModules();

  ({ app } = await import("../app.js"));
  prisma = (await import("../shared/infra/prisma.js")).default;
  const { seedTenants, seedTenantConfig, cookieFor } = await import("./helpers.js");

  ({ acme } = await seedTenants());
  // Un tenant con la caja PRENDIDA: es el caso que se trababa.
  await seedTenantConfig(acme.id, { cashRegisterEnabled: true });
  adminCookie = cookieFor(acme.users.find((u) => u.role === "ADMIN"));

  order = await prisma.order.create({
    data: { tenantId: acme.id, total: 1000, origin: "ADMIN", paymentMethod: "CASH" },
  });
});

afterAll(async () => {
  await prisma.$disconnect();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("caja y despacho congelados", () => {
  it.each([
    ["get", "/cash-register/current"],
    ["get", "/couriers"],
    ["get", "/delivery-runs"],
    ["get", "/me/deliveries"],
    ["post", "/orders/1/dispatch"],
    ["patch", "/orders/1/location"],
  ])("%s %s → 404 MODULE_DISABLED", async (method, path) => {
    const res = await request(app)[method](path).set("Cookie", adminCookie).send({});

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("MODULE_DISABLED");
  });

  it("la tarifa de envío sigue andando: la usa el checkout de la tienda", async () => {
    const res = await request(app).get("/delivery/tiers").set("Cookie", adminCookie);

    expect(res.status).toBe(200);
  });

  it("/auth/me no lista los permisos congelados, así el panel oculta esos menús", async () => {
    const res = await request(app).get("/auth/me").set("Cookie", adminCookie);
    const permisos = res.body.usuario.permissions;

    expect(permisos).toEqual(expect.arrayContaining(["catalogo", "ordenes", "configuracion"]));
    for (const congelado of ["caja", "caja:configurar", "despacho", "repartidores", "mis-envios"]) {
      expect(permisos).not.toContain(congelado);
    }
  });

  it("una orden que quedó asignada a un cadete se completa desde el panel", async () => {
    const courier = await prisma.courier.create({
      data: { tenantId: acme.id, name: "Pau", phone: "5492645550001" },
    });
    const run = await prisma.deliveryRun.create({
      data: { tenantId: acme.id, courierId: courier.id, departedAt: new Date() },
    });
    const asignada = await prisma.order.create({
      data: {
        tenantId: acme.id,
        total: 1000,
        origin: "ADMIN",
        status: "READY",
        paymentMethod: "CASH",
        fulfillmentMethod: "DELIVERY",
        addressText: "San Martín 123",
        courierId: courier.id,
        dispatchedAt: new Date(),
        dispatchedById: acme.users[0].id,
        deliveryRunId: run.id,
        runPosition: 1,
      },
    });

    const res = await request(app)
      .patch(`/orders/${asignada.id}`)
      .set("Cookie", adminCookie)
      .send({ status: "COMPLETED" });

    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({ status: "COMPLETED", paymentStatus: "PAID_IN_FULL" });
  });

  it("con la caja del tenant prendida, un cobro no exige turno abierto", async () => {
    const res = await request(app)
      .post(`/orders/${order.id}/payments`)
      .set("Cookie", adminCookie)
      .send({ kind: "PAYMENT", channel: "CASH", amount: 1000 });

    expect(res.status).toBe(201);
    expect(await prisma.cashMovement.count({ where: { orderId: order.id } })).toBe(0);
  });
});
