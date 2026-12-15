import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, seedTenantConfig, cookieFor } from "./helpers.js";

// Tarea 9 de AUDIT: el archivado lo dispara el cierre de caja, así que sin caja lo
// entregado y lo cancelado se acumulaba en el tablero para siempre. Sin caja, el
// tablero muestra lo terminado de hoy; lo abierto, siempre.
let acme;
let cookie;
const ordenes = {};

async function crearOrden(status, { diasAtras = 0, ...data } = {}) {
  const order = await prisma.order.create({
    data: { tenantId: acme.id, total: 1000, origin: "ADMIN", status, ...data },
  });
  if (diasAtras) {
    // `updatedAt` lo pone Prisma: para envejecerla hay que ir por SQL.
    await prisma.$executeRaw`UPDATE "Order" SET "updatedAt" = now() - make_interval(days => ${diasAtras}) WHERE id = ${order.id}`;
  }
  return order;
}

async function idsEnElTablero() {
  const res = await request(app).get("/orders/all?limit=100").set("Cookie", cookie);
  expect(res.status).toBe(200);
  return res.body.orders.map((o) => o.id);
}

beforeAll(async () => {
  ({ acme } = await seedTenants());
  cookie = cookieFor(acme.users.find((u) => u.role === "ADMIN"));

  ordenes.entregadaAyer = await crearOrden("COMPLETED", { diasAtras: 2 });
  ordenes.canceladaAyer = await crearOrden("CANCELLED", { diasAtras: 2 });
  ordenes.entregadaHoy = await crearOrden("COMPLETED");
  ordenes.abiertaVieja = await crearOrden("NEW", { diasAtras: 5 });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("tablero sin caja", () => {
  it("lo terminado antes de hoy no se ve; lo de hoy y lo abierto sí", async () => {
    await seedTenantConfig(acme.id, { cashRegisterEnabled: false });

    const ids = await idsEnElTablero();

    expect(ids).not.toContain(ordenes.entregadaAyer.id);
    expect(ids).not.toContain(ordenes.canceladaAyer.id);
    expect(ids).toContain(ordenes.entregadaHoy.id);
    expect(ids).toContain(ordenes.abiertaVieja.id);
  });

  it("los contadores cuentan lo mismo que muestra el tablero", async () => {
    await seedTenantConfig(acme.id, { cashRegisterEnabled: false });

    const res = await request(app).get("/orders/counts").set("Cookie", cookie);

    expect(res.body.counts.COMPLETED).toBe(1);
    expect(res.body.counts.CANCELLED).toBe(0);
    expect(res.body.counts.NEW).toBe(1);
  });

  it("una cancelada con plata por devolver se ve hasta que se devuelve, aunque esté archivada", async () => {
    await seedTenantConfig(acme.id, { cashRegisterEnabled: false });
    const porDevolver = await crearOrden("CANCELLED", { diasAtras: 2, paymentStatus: "APPROVED" });
    const archivada = await crearOrden("CANCELLED", {
      diasAtras: 2,
      paymentStatus: "DEPOSIT_PAID",
      archivedAt: new Date(),
    });
    const devuelta = await crearOrden("CANCELLED", { diasAtras: 2, paymentStatus: "REFUNDED" });
    const entregada = await crearOrden("COMPLETED", { diasAtras: 2, paymentStatus: "PAID_IN_FULL" });

    const ids = await idsEnElTablero();
    expect(ids).toContain(porDevolver.id);
    expect(ids).toContain(archivada.id);
    expect(ids).not.toContain(devuelta.id);
    expect(ids).not.toContain(entregada.id);

    const counts = await request(app).get("/orders/counts").set("Cookie", cookie);
    expect(counts.body.counts.CANCELLED).toBe(2);
  });

  it("con caja, el corte lo hace el cierre del turno: el tablero no corta por día", async () => {
    await seedTenantConfig(acme.id, { cashRegisterEnabled: true });

    const ids = await idsEnElTablero();

    expect(ids).toContain(ordenes.entregadaAyer.id);
  });
});
