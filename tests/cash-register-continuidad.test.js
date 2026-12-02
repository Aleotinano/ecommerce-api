import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";

const prisma = (await import("../shared/infra/prisma.js")).default;
const { Prisma } = await import("../generated/prisma/index.js");
const { app } = await import("../app.js");
const { CashRegisterModel } = await import("../modules/_frozen/cash-register/index.js");
const { STALE_SESSION_HOURS } = await import(
  "../modules/_frozen/cash-register/internal/constants.js"
);
const { shiftAt } = await import("../modules/_frozen/cash-register/shifts.js");
const { seedTenants, seedTenantConfig, cookieFor } = await import("./helpers.js");

// La caja es MANUAL: la abre una persona y la cierra una persona. Lo que se prueba
// acá es lo que une un turno con el siguiente —el cajón arrastra, el retiro no— y el
// aviso de la caja que quedó abierta porque nadie la cerró.

let acme;
let cookie;
let adminId;

async function resetCaja() {
  await prisma.cashMovement.deleteMany({ where: { tenantId: acme.id } });
  await prisma.cashRegisterSession.deleteMany({ where: { tenantId: acme.id } });
}

/** Envejece el turno abierto: la hora "ahora" no se puede mockear por HTTP. */
function envejecer(sessionId, horas) {
  return prisma.cashRegisterSession.update({
    where: { id: sessionId },
    data: { openedAt: new Date(Date.now() - horas * 60 * 60 * 1000) },
  });
}

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id, { cashRegisterEnabled: true });
  await CashRegisterModel.ensureDefaultCategories({ tenantId: acme.id });

  adminId = acme.users.find((u) => u.role === "ADMIN").id;
  cookie = cookieFor(acme.users.find((u) => u.role === "ADMIN"));
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetCaja();
});

describe("cerrar deja la caja cerrada", () => {
  it("después del cierre no queda ningún turno abierto", async () => {
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: adminId });

    const cerrado = await CashRegisterModel.close({
      tenantId: acme.id,
      countedCashAmount: 5000,
      closedById: adminId,
    });

    expect(cerrado.status).toBe("CLOSED");
    expect(
      await prisma.cashRegisterSession.count({
        where: { tenantId: acme.id, status: "OPEN" },
      })
    ).toBe(0);
  });

  it("GET /current devuelve null con la caja cerrada, y no es un error", async () => {
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: adminId });
    await CashRegisterModel.close({
      tenantId: acme.id,
      countedCashAmount: 100,
      closedById: adminId,
    });

    const res = await request(app).get("/cash-register/current").set("Cookie", cookie);

    expect(res.status).toBe(200);
    expect(res.body.session).toBeNull();
  });

  it("cerrar dos veces seguidas es un 409, no un segundo arqueo", async () => {
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: adminId });
    await CashRegisterModel.close({
      tenantId: acme.id,
      countedCashAmount: 2000,
      closedById: adminId,
    });

    await expect(
      CashRegisterModel.close({
        tenantId: acme.id,
        countedCashAmount: 2000,
        closedById: adminId,
      })
    ).rejects.toMatchObject({ code: "CASH_SESSION_NOT_OPEN", statusCode: 409 });
  });
});

describe("el cajón arrastra", () => {
  it("abrir sin monto continúa la caja en vez de resetearla", async () => {
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: adminId });
    await CashRegisterModel.close({
      tenantId: acme.id,
      countedCashAmount: 4200,
      closedById: adminId,
    });

    const abierto = await CashRegisterModel.open({ tenantId: acme.id, openedById: adminId });

    expect(abierto.openingAmount).toBe(4200);
  });

  it("abrir con 0 explícito sí arranca el cajón vacío", async () => {
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: adminId });
    await CashRegisterModel.close({
      tenantId: acme.id,
      countedCashAmount: 4200,
      closedById: adminId,
    });

    const abierto = await CashRegisterModel.open({
      tenantId: acme.id,
      openingAmount: 0,
      openedById: adminId,
    });

    expect(abierto.openingAmount).toBe(0);
  });

  it("POST /open sin body arrastra, y el panel ve el monto que le tocó", async () => {
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: adminId });
    await CashRegisterModel.close({
      tenantId: acme.id,
      countedCashAmount: 1500,
      closedById: adminId,
    });

    const res = await request(app)
      .post("/cash-register/open")
      .set("Cookie", cookie)
      .send({});

    expect(res.status).toBe(201);
    expect(res.body.session.openingAmount).toBe(1500);
  });

  it("no abre un segundo turno si ya hay uno abierto", async () => {
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 100, openedById: adminId });

    await expect(
      CashRegisterModel.open({ tenantId: acme.id, openingAmount: 100, openedById: adminId })
    ).rejects.toMatchObject({ code: "CASH_SESSION_ALREADY_OPEN", statusCode: 409 });

    expect(await prisma.cashRegisterSession.count({ where: { tenantId: acme.id } })).toBe(1);
  });
});

describe("caja chica y caja grande", () => {
  // Lo que pidió el local: la plata se lleva todos los días y queda un fondo para
  // arrancar mañana. Sin esto, la caja del día siguiente amanecía con plata que ya no
  // está en el cajón.
  it("retirar una parte deja la caja chica para el turno siguiente", async () => {
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: adminId });

    const cerrado = await CashRegisterModel.close({
      tenantId: acme.id,
      countedCashAmount: 50000,
      withdrawnCashAmount: 40000,
      closedById: adminId,
    });

    expect(cerrado.withdrawnCashAmount).toBe(40000);
    expect(cerrado.pettyCashAmount).toBe(10000);
    // El arqueo se firma con lo CONTADO: el retiro pasa después y no mueve la
    // diferencia.
    expect(cerrado.countedCashAmount).toBe(50000);

    const abierta = await CashRegisterModel.open({ tenantId: acme.id, openedById: adminId });
    expect(abierta.openingAmount).toBe(10000);
  });

  it("llevarse todo deja el cajón en cero para mañana", async () => {
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: adminId });

    const cerrado = await CashRegisterModel.close({
      tenantId: acme.id,
      countedCashAmount: 7500,
      withdrawnCashAmount: 7500,
      closedById: adminId,
    });

    expect(cerrado.pettyCashAmount).toBe(0);

    const abierta = await CashRegisterModel.open({ tenantId: acme.id, openedById: adminId });
    expect(abierta.openingAmount).toBe(0);
  });

  it("no se puede retirar más de lo contado", async () => {
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: adminId });

    await expect(
      CashRegisterModel.close({
        tenantId: acme.id,
        countedCashAmount: 1000,
        withdrawnCashAmount: 1200,
        closedById: adminId,
      })
    ).rejects.toMatchObject({
      code: "CASH_WITHDRAWAL_EXCEEDS_COUNT",
      statusCode: 409,
    });

    // Y el turno sigue abierto: el 409 frena antes de firmar nada.
    expect(
      await prisma.cashRegisterSession.count({
        where: { tenantId: acme.id, status: "OPEN" },
      })
    ).toBe(1);
  });

  it("sin declarar retiro arrastra todo", async () => {
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: adminId });

    const cerrado = await CashRegisterModel.close({
      tenantId: acme.id,
      countedCashAmount: 3200,
      closedById: adminId,
    });

    expect(cerrado.withdrawnCashAmount).toBe(0);
    expect(cerrado.pettyCashAmount).toBe(3200);
  });
});

describe("el turno tiene nombre", () => {
  // El turno que corresponde AHORA, con el horario por defecto: el test corre a
  // cualquier hora, así que el esperado sale de la misma fuente que el servicio.
  const ahora = () => shiftAt(new Date());

  it("abrir sin declarar turno toma el que corresponde a la hora", async () => {
    const abierta = await CashRegisterModel.open({
      tenantId: acme.id,
      openingAmount: 0,
      openedById: adminId,
    });

    expect(abierta.shift).toBe(ahora());
  });

  it("el turno declarado gana sobre el horario", async () => {
    // Quien abre sabe mejor que el reloj: arrancar el vespertino una hora antes es
    // normal, y el horario es una sugerencia.
    const otro = ahora() === "NIGHT" ? "MORNING" : "NIGHT";

    const abierta = await CashRegisterModel.open({
      tenantId: acme.id,
      openingAmount: 0,
      shift: otro,
      openedById: adminId,
    });

    expect(abierta.shift).toBe(otro);
  });

  it("por HTTP el turno viaja en el body de la apertura", async () => {
    const res = await request(app)
      .post("/cash-register/open")
      .set("Cookie", cookie)
      .send({ shift: "AFTERNOON" });

    expect(res.status).toBe(201);
    expect(res.body.session.shift).toBe("AFTERNOON");
  });

  it("un turno inventado se rechaza con 400", async () => {
    const res = await request(app)
      .post("/cash-register/open")
      .set("Cookie", cookie)
      .send({ shift: "SIESTA" });

    expect(res.status).toBe(400);
  });

  it("GET /current sugiere el turno TAMBIÉN con la caja cerrada", async () => {
    // Es justo cuando el panel pinta el formulario de apertura y necesita dejar el
    // botón correcto marcado.
    const sinCaja = await request(app).get("/cash-register/current").set("Cookie", cookie);

    expect(sinCaja.body.session).toBeNull();
    expect(sinCaja.body.shiftSugerido).toBe(ahora());

    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: adminId });

    const conCaja = await request(app).get("/cash-register/current").set("Cookie", cookie);
    expect(conCaja.body.shiftSugerido).toBe(ahora());
  });

  it("el horario del tenant cambia lo que se sugiere", async () => {
    // Un horario que pone TODO el día dentro del nocturno: arranca a las 00:01 y los
    // otros dos quedan al final, así que a cualquier hora del test sugiere NIGHT.
    await prisma.tenantConfig.update({
      where: { tenantId: acme.id },
      data: {
        cashShiftStarts: { night: "00:01", morning: "23:58", afternoon: "23:59" },
      },
    });

    const res = await request(app).get("/cash-register/current").set("Cookie", cookie);
    expect(res.body.shiftSugerido).toBe("NIGHT");

    await prisma.tenantConfig.update({
      where: { tenantId: acme.id },
      data: { cashShiftStarts: Prisma.DbNull },
    });
  });
});

describe("cuánto se movió en el turno", () => {
  it("el turno abierto separa lo movido del arqueo del cajón", async () => {
    await CashRegisterModel.open({
      tenantId: acme.id,
      openingAmount: 5000,
      openedById: adminId,
    });

    const aporte = await prisma.cashCategory.findFirst({
      where: { tenantId: acme.id, key: "aporte-cambio" },
    });
    const gasto = await prisma.cashCategory.findFirst({
      where: { tenantId: acme.id, key: "insumos" },
    });

    for (const [categoryId, channel, amount] of [
      [aporte.id, "CASH", 1000],
      [gasto.id, "CASH", 400],
      [aporte.id, "TRANSFER", 8000],
    ]) {
      await request(app)
        .post("/cash-register/movements")
        .set("Cookie", cookie)
        .send({ channel, amount, categoryId })
        .expect(201);
    }

    const { body } = await request(app).get("/cash-register/current").set("Cookie", cookie);

    expect(body.session.totals.cashNet).toBe(600);
    expect(body.session.totals.transferTotal).toBe(8000);
    expect(body.session.totals.movedTotal).toBe(8600);
    // El esperado del cajón SÍ lleva la apertura adentro: son preguntas distintas.
    expect(body.session.totals.expectedCashAmount).toBe(5600);
  });

  it("un turno cerrado saca lo movido del snapshot, no de los movimientos de hoy", async () => {
    await CashRegisterModel.open({
      tenantId: acme.id,
      openingAmount: 2000,
      openedById: adminId,
    });

    const aporte = await prisma.cashCategory.findFirst({
      where: { tenantId: acme.id, key: "aporte-cambio" },
    });
    await request(app)
      .post("/cash-register/movements")
      .set("Cookie", cookie)
      .send({ channel: "CASH", amount: 3000, categoryId: aporte.id })
      .expect(201);

    const cerrado = await CashRegisterModel.close({
      tenantId: acme.id,
      countedCashAmount: 5000,
      closedById: adminId,
    });

    const detalle = await CashRegisterModel.getById({ tenantId: acme.id, id: cerrado.id });

    // 5000 esperado − 2000 de apertura = 3000 movidos.
    expect(detalle.totals.cashNet).toBe(3000);
    expect(detalle.totals.movedTotal).toBe(3000);
    expect(detalle.totals.expectedCashAmount).toBe(5000);
  });
});

describe("la caja que nadie cerró", () => {
  it("recién abierta no está olvidada", async () => {
    await CashRegisterModel.open({ tenantId: acme.id, openingAmount: 0, openedById: adminId });

    const res = await request(app).get("/cash-register/current").set("Cookie", cookie);

    expect(res.body.session.olvidada).toBe(false);
    expect(res.body.session.abiertaHaceHoras).toBeLessThan(1);
  });

  it("abierta desde ayer sale marcada, con las horas que lleva", async () => {
    const turno = await CashRegisterModel.open({
      tenantId: acme.id,
      openingAmount: 0,
      openedById: adminId,
    });
    await envejecer(turno.id, STALE_SESSION_HOURS + 1);

    const res = await request(app).get("/cash-register/current").set("Cookie", cookie);

    expect(res.body.session.olvidada).toBe(true);
    expect(res.body.session.abiertaHaceHoras).toBeCloseTo(STALE_SESSION_HOURS + 1, 0);
  });

  it("olvidada avisa, no bloquea: se le puede cargar un movimiento igual", async () => {
    const turno = await CashRegisterModel.open({
      tenantId: acme.id,
      openingAmount: 0,
      openedById: adminId,
    });
    await envejecer(turno.id, STALE_SESSION_HOURS + 5);

    const categoria = await prisma.cashCategory.findFirst({
      where: { tenantId: acme.id, key: "insumos" },
    });

    const res = await request(app)
      .post("/cash-register/movements")
      .set("Cookie", cookie)
      .send({ channel: "CASH", amount: 500, categoryId: categoria.id });

    expect(res.status).toBe(201);
  });
});
