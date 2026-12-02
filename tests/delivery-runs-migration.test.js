import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import prisma from "../shared/infra/prisma.js";
import { seedTenants } from "./helpers.js";

// Lo que garantiza la BASE, no el servicio: las constraints de
// 20260927120000_delivery_runs y su backfill. Si alguien afloja una, el servicio
// puede seguir andando y la fila a medio escribir recién aparece en un arqueo.

const MIGRATION = new URL(
  "../prisma/migrations/20260927120000_delivery_runs/migration.sql",
  import.meta.url,
);

let acme;
let pau;
let cris;

const T0 = new Date("2026-09-27T13:00:00Z");
const minutos = (n) => new Date(T0.getTime() + n * 60_000);

async function crearCadete(name, phone) {
  return prisma.courier.create({ data: { tenantId: acme.id, name, phone } });
}

function crearOrden(data = {}) {
  return prisma.order.create({
    data: {
      tenantId: acme.id,
      total: 5000,
      status: "READY",
      fulfillmentMethod: "DELIVERY",
      paymentMethod: "CASH",
      addressText: "Mitre 412",
      ...data,
    },
  });
}

function crearVuelta(courierId, data = {}) {
  return prisma.deliveryRun.create({ data: { tenantId: acme.id, courierId, ...data } });
}

// Una orden asignada a la vuelta, con el sello de despacho que exige el CHECK de 2026-09.
function enVuelta(run, data = {}) {
  return crearOrden({
    courierId: run.courierId,
    dispatchedAt: T0,
    deliveryRunId: run.id,
    runPosition: 1,
    ...data,
  });
}

function limpiarReparto() {
  return prisma.$transaction([
    prisma.order.deleteMany({ where: { tenantId: acme.id } }),
    prisma.courierSettlement.deleteMany({ where: { tenantId: acme.id } }),
    prisma.deliveryRun.deleteMany({ where: { tenantId: acme.id } }),
  ]);
}

beforeAll(async () => {
  ({ acme } = await seedTenants());
  pau = await crearCadete("Pau", "5492644000001");
  cris = await crearCadete("Cris", "5492644000002");
});

beforeEach(limpiarReparto);

afterAll(async () => {
  await limpiarReparto();
  await prisma.$disconnect();
});

describe("DeliveryRun — una sola vuelta «por salir» por cadete", () => {
  it("rechaza una segunda vuelta sin salir del mismo cadete", async () => {
    await crearVuelta(pau.id);
    await expect(crearVuelta(pau.id)).rejects.toThrow();
  });

  it("con la primera ya en la calle, la próxima vuelta se puede abrir", async () => {
    await crearVuelta(pau.id, { departedAt: T0 });
    await expect(crearVuelta(pau.id)).resolves.toMatchObject({ departedAt: null });
  });

  it("cada cadete tiene la suya", async () => {
    await crearVuelta(pau.id);
    await expect(crearVuelta(cris.id)).resolves.toBeTruthy();
  });
});

describe("Order ↔ DeliveryRun", () => {
  it("rechaza una orden de Cris colgada de la vuelta de Pau (FK compuesta)", async () => {
    const run = await crearVuelta(pau.id);
    await expect(enVuelta(run, { courierId: cris.id })).rejects.toThrow(
      /Order_deliveryRunId_courierId_fkey/,
    );
  });

  it("vuelta sin posición, o posición sin vuelta, es una fila a medio escribir", async () => {
    const run = await crearVuelta(pau.id);
    await expect(enVuelta(run, { runPosition: null })).rejects.toThrow(/Order_delivery_run_check/);
    await expect(crearOrden({ runPosition: 3 })).rejects.toThrow(/Order_delivery_run_check/);
  });

  it("no puede haber intento fallido fuera de una vuelta", async () => {
    await expect(crearOrden({ attemptFailedAt: T0 })).rejects.toThrow(/Order_attempt_failed_check/);
  });

  it("«reintentar al final» sin un intento fallido no existe", async () => {
    const run = await crearVuelta(pau.id, { departedAt: T0 });
    await expect(enVuelta(run, { retryQueuedAt: T0 })).rejects.toThrow(
      /Order_attempt_failed_check/,
    );
  });
});

describe("Order — entrega", () => {
  it("una entrega sin quién la marcó se rechaza", async () => {
    const run = await crearVuelta(pau.id, { departedAt: T0 });
    await expect(enVuelta(run, { deliveredAt: T0 })).rejects.toThrow(/Order_delivered_check/);
  });

  it("una entrega fuera de una vuelta se rechaza", async () => {
    await expect(
      crearOrden({ deliveredAt: T0, deliveredBy: "STAFF" }),
    ).rejects.toThrow(/Order_delivered_check/);
  });

  it("la que marcó el cadete no puede tener un User detrás", async () => {
    const run = await crearVuelta(pau.id, { departedAt: T0 });
    const admin = acme.users.find((u) => u.role === "ADMIN");

    await expect(
      enVuelta(run, { deliveredAt: T0, deliveredBy: "COURIER", deliveredById: admin.id }),
    ).rejects.toThrow(/Order_delivered_check/);
    await expect(
      enVuelta(run, { deliveredAt: T0, deliveredBy: "COURIER" }),
    ).resolves.toMatchObject({ deliveredBy: "COURIER" });
  });

  it("«¿cómo pagó?» sin entrega, o por MercadoPago, se rechaza", async () => {
    const run = await crearVuelta(pau.id, { departedAt: T0 });
    await expect(enVuelta(run, { collectedVia: "CASH" })).rejects.toThrow(/Order_delivered_check/);
    await expect(
      enVuelta(run, { deliveredAt: T0, deliveredBy: "STAFF", collectedVia: "GATEWAY" }),
    ).rejects.toThrow(/Order_collected_via_check/);
  });
});

describe("CourierSettlement", () => {
  const rendicion = (data = {}) =>
    prisma.courierSettlement.create({
      data: {
        tenantId: acme.id,
        courierId: pau.id,
        expectedCash: 7500,
        transferTotal: 0,
        receivedCash: 7500,
        difference: 0,
        ...data,
      },
    });

  it("sin diferencia no pide nota", async () => {
    await expect(rendicion()).resolves.toBeTruthy();
  });

  it("con diferencia exige la nota", async () => {
    const faltan = { receivedCash: 7000, difference: -500 };
    await expect(rendicion(faltan)).rejects.toThrow(/CourierSettlement_difference_note_check/);
    await expect(rendicion({ ...faltan, note: "   " })).rejects.toThrow(
      /CourierSettlement_difference_note_check/,
    );
    await expect(rendicion({ ...faltan, note: "Faltó el vuelto de un pedido" })).resolves.toBeTruthy();
  });

  it("la diferencia es recibido − esperado, no un número suelto", async () => {
    await expect(
      rendicion({ receivedCash: 7000, difference: 500, note: "al revés" }),
    ).rejects.toThrow(/CourierSettlement_amounts_check/);
  });

  it("una orden de Cris no entra en la rendición de Pau", async () => {
    const run = await crearVuelta(cris.id, { departedAt: T0 });
    const deCris = await enVuelta(run, { deliveredAt: T0, deliveredBy: "STAFF" });
    const dePau = await rendicion();

    await expect(
      prisma.order.update({ where: { id: deCris.id }, data: { courierSettlementId: dePau.id } }),
    ).rejects.toThrow(/Order_courierSettlementId_courierId_fkey/);
  });

  it("no se rinde lo que no se entregó", async () => {
    const run = await crearVuelta(pau.id, { departedAt: T0 });
    const order = await enVuelta(run);
    const r = await rendicion();

    await expect(
      prisma.order.update({ where: { id: order.id }, data: { courierSettlementId: r.id } }),
    ).rejects.toThrow(/Order_settlement_check/);
  });
});

describe("backfill: lo despachado y abierto pasa a una vuelta ya salida", () => {
  // El bloque real de la migración, no una copia: si alguien lo cambia, el test
  // corre lo que va a correr en producción.
  function backfillStatements() {
    const sql = readFileSync(MIGRATION, "utf8");
    const block = sql.split("-- BACKFILL:BEGIN")[1].split("-- BACKFILL:END")[0];

    return block
      .split(/;\s*\n/)
      .map((statement) =>
        statement
          .split("\n")
          .filter((line) => !line.trim().startsWith("--"))
          .join("\n")
          .trim(),
      )
      .filter(Boolean);
  }

  async function correrBackfill() {
    for (const statement of backfillStatements()) {
      await prisma.$executeRawUnsafe(statement);
    }
  }

  // Como quedaba una orden despachada antes de esta migración: cadete y sello, sin vuelta.
  const despachada = (courierId, minuto, data = {}) =>
    crearOrden({ courierId, dispatchedAt: minutos(minuto), ...data });

  it("una vuelta por cadete, salida en el primer despacho, paradas en orden de despacho", async () => {
    const segunda = await despachada(pau.id, 10);
    const primera = await despachada(pau.id, 0);
    const deCris = await despachada(cris.id, 5);

    await correrBackfill();

    const runs = await prisma.deliveryRun.findMany({
      where: { tenantId: acme.id },
      orderBy: { courierId: "asc" },
    });
    expect(runs).toHaveLength(2);

    const runPau = runs.find((run) => run.courierId === pau.id);
    expect(runPau).toMatchObject({
      createdAt: minutos(0),
      departedAt: minutos(0),
      lastEventAt: minutos(10),
    });

    const orders = await prisma.order.findMany({
      where: { id: { in: [primera.id, segunda.id, deCris.id] } },
    });
    const byId = new Map(orders.map((order) => [order.id, order]));

    expect(byId.get(primera.id)).toMatchObject({ deliveryRunId: runPau.id, runPosition: 1 });
    expect(byId.get(segunda.id)).toMatchObject({ deliveryRunId: runPau.id, runPosition: 2 });
    expect(byId.get(deCris.id).deliveryRunId).toBe(
      runs.find((run) => run.courierId === cris.id).id,
    );
  });

  it("no toca lo terminal ni lo que no tiene cadete", async () => {
    const entregada = await despachada(pau.id, 0, { status: "COMPLETED" });
    const cancelada = await despachada(pau.id, 0, { status: "CANCELLED" });
    const sinCadete = await crearOrden();

    await correrBackfill();

    expect(await prisma.deliveryRun.count({ where: { tenantId: acme.id } })).toBe(0);
    const orders = await prisma.order.findMany({
      where: { id: { in: [entregada.id, cancelada.id, sinCadete.id] } },
    });
    expect(orders.every((order) => order.deliveryRunId == null)).toBe(true);
  });

  it("es idempotente: correrlo de nuevo no duplica vueltas", async () => {
    await despachada(pau.id, 0);
    await correrBackfill();
    await correrBackfill();

    expect(await prisma.deliveryRun.count({ where: { tenantId: acme.id } })).toBe(1);
  });
});
