import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { randomBytes } from "node:crypto";
import request from "supertest";

process.env.SECRET_ENC_KEY ||= randomBytes(32).toString("hex");

// La red a Mercado Pago es lo único que se reemplaza: el filtro, el guardado y la
// vinculación corren de verdad contra la DB de test.
const { verifyMock, searchMock } = vi.hoisted(() => ({
  verifyMock: vi.fn(),
  searchMock: vi.fn(),
}));
vi.mock("../shared/infra/mercadopago-account.js", () => ({
  verifyAccessToken: verifyMock,
  paymentClientFor: () => ({ search: searchMock }),
}));

const prisma = (await import("../shared/infra/prisma.js")).default;
const { app } = await import("../app.js");
const { OrderModel } = await import("../modules/orders/orders.service.js");
const { MovementModel } = await import("../modules/payments/movements/movements.service.js");
const { importMovements } = await import("../modules/payments/movements/use-cases/import.js");
const { isIncomingTransfer, toMovement } = await import("../modules/payments/movements/lib/mercadopago.js");
const { encryptSecret } = await import("../shared/infra/crypto.js");
const { seedTenants, seedTenantConfig, cookieFor } = await import("./helpers.js");

const MP_USER = "999000111";

// Las tres formas reales que devolvió `/v1/payments/search` en la prueba del
// 2026-10-01, recortadas a lo que importa y anonimizadas.
function inflow({ id, amount = 10, approved = "2026-10-01T09:30:41.000-04:00", payer } = {}) {
  return {
    id,
    status: "approved",
    operation_type: "account_fund",
    payment_type_id: "bank_transfer",
    payment_method_id: "cvu",
    transaction_amount: amount,
    date_created: approved,
    date_approved: approved,
    collector_id: Number(MP_USER),
    payer: payer ?? {
      id: MP_USER,
      email: "titular@example.com",
      identification: { type: "CUIL", number: "20000000001" },
      first_name: null,
      last_name: null,
    },
    point_of_interaction: {
      type: "PSP_TRANSFER",
      sub_type: "INTER_PSP",
      business_info: { unit: "digital_accounts_cards", sub_unit: "money_inflows" },
      forward_data: { concept: null },
      transaction_data: { bank_info: { payer: { long_name: null } } },
    },
  };
}

function outflow(id) {
  return {
    id,
    status: "approved",
    operation_type: "money_transfer",
    payment_type_id: "digital_currency",
    transaction_amount: 2000,
    date_created: "2026-09-29T14:07:59.000-04:00",
    date_approved: "2026-09-29T14:08:00.000-04:00",
    payer_id: Number(MP_USER),
    collector: { id: 555000 },
    point_of_interaction: {
      type: "PSP_TRANSFER",
      sub_type: "INTRA_PSP",
      business_info: { unit: "digital_accounts_cards", sub_unit: "money_outflows" },
    },
  };
}

function testUserFund(id) {
  return {
    id,
    status: "approved",
    operation_type: "account_fund",
    payment_type_id: "account_money",
    transaction_amount: 1000,
    date_created: "2026-02-12T19:53:36.000-04:00",
    date_approved: "2026-02-12T19:53:36.000-04:00",
    collector_id: Number(MP_USER),
    payer: { id: MP_USER, email: "test_user_1@testuser.com" },
    point_of_interaction: {
      type: "UNSPECIFIED",
      business_info: { unit: "cross", sub_unit: "core" },
    },
  };
}

const page = (results, total = results.length) => ({ results, paging: { total, offset: 0 } });

let acme;
let shopco;
let acmeVariant;
let acmeAdmin;
let acmeCookie;
let nextExternalId = 1;

async function connectAccount(tenantId) {
  await prisma.tenantConfig.update({
    where: { tenantId },
    data: {
      mercadoPagoAccessToken: encryptSecret("APP_USR-token-de-prueba"),
      mercadoPagoUserId: MP_USER,
    },
  });
}

async function movement(tenantId, amount, receivedAt = new Date()) {
  return prisma.accountMovement.create({
    data: {
      tenantId,
      source: "MERCADOPAGO",
      externalId: `t-${nextExternalId++}`,
      amount,
      receivedAt,
      raw: {},
    },
  });
}

async function order({ paymentMethod = "TRANSFER", quantity = 1, ...overrides } = {}) {
  const created = await OrderModel.createDraft({
    tenantId: acme.id,
    items: [{ productId: acmeVariant.productId, variantId: acmeVariant.id, quantity }],
  });
  return prisma.order.update({
    where: { id: created.id },
    data: { paymentMethod, ...overrides },
  });
}

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  await seedTenantConfig(acme.id);
  await seedTenantConfig(shopco.id);

  acmeVariant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  acmeAdmin = acme.users.find((u) => u.role === "ADMIN");
  acmeCookie = cookieFor(acmeAdmin);
});

beforeEach(() => {
  verifyMock.mockReset();
  searchMock.mockReset();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("qué pago de MP es una transferencia entrante", () => {
  it("deja pasar solo la entrada: ni las salidas ni las cargas del usuario de prueba", () => {
    expect(isIncomingTransfer(inflow({ id: 1 }), MP_USER)).toBe(true);
    expect(isIncomingTransfer(outflow(2), MP_USER)).toBe(false);
    expect(isIncomingTransfer(testUserFund(3), MP_USER)).toBe(false);
  });

  it("no toma la plata que entró a OTRA cuenta", () => {
    expect(isIncomingTransfer(inflow({ id: 1 }), "123")).toBe(false);
  });

  it("si el pagador es el propio titular, no lo muestra como pagador", () => {
    const movement = toMovement(inflow({ id: 1 }), acme.id);
    expect(movement).toMatchObject({
      externalId: "1",
      amount: 10,
      payerName: null,
      payerDocument: null,
    });
    expect(movement.receivedAt.toISOString()).toBe("2026-10-01T13:30:41.000Z");
  });

  it("si es un tercero, toma su nombre y documento", () => {
    const movement = toMovement(
      inflow({
        id: 1,
        payer: {
          id: "777",
          first_name: "Juan",
          last_name: "Pérez",
          identification: { type: "DNI", number: "30111222" },
        },
      }),
      acme.id
    );
    expect(movement).toMatchObject({ payerName: "Juan Pérez", payerDocument: "30111222" });
  });
});

describe("importMovements", () => {
  it("sin cuenta conectada → 409 MERCADOPAGO_ACCOUNT_NOT_CONNECTED", async () => {
    await expect(importMovements({ tenantId: shopco.id })).rejects.toMatchObject({
      code: "MERCADOPAGO_ACCOUNT_NOT_CONNECTED",
      statusCode: 409,
    });
  });

  it("importa solo las entradas, y correrlo dos veces no duplica", async () => {
    await connectAccount(acme.id);
    searchMock.mockResolvedValue(page([inflow({ id: 5001 }), outflow(5002), testUserFund(5003)]));

    const first = await importMovements({ tenantId: acme.id });
    expect(first).toEqual({ fetched: 3, matched: 1, created: 1 });

    const second = await importMovements({ tenantId: acme.id });
    expect(second.created).toBe(0);

    const stored = await prisma.accountMovement.findMany({
      where: { tenantId: acme.id, externalId: "5001" },
    });
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ status: "UNMATCHED", amount: 10 });
  });

  it("pagina contra paging.total, aunque MP devuelva menos de lo pedido", async () => {
    searchMock
      .mockResolvedValueOnce(page([inflow({ id: 6001 }), inflow({ id: 6002 })], 3))
      .mockResolvedValueOnce(page([inflow({ id: 6003 })], 3));

    const result = await importMovements({ tenantId: acme.id });

    expect(searchMock).toHaveBeenCalledTimes(2);
    expect(searchMock.mock.calls[1][0].options.offset).toBe(2);
    expect(result).toMatchObject({ fetched: 3, created: 3 });
  });

  it("dry-run no escribe nada", async () => {
    searchMock.mockResolvedValue(page([inflow({ id: 7001 })]));

    const result = await importMovements({ tenantId: acme.id, dryRun: true });

    expect(result).toMatchObject({ matched: 1, created: 0 });
    expect(
      await prisma.accountMovement.count({ where: { externalId: "7001" } })
    ).toBe(0);
  });

  it("un token que MP rechaza → 409 MERCADOPAGO_TOKEN_INVALID", async () => {
    searchMock.mockRejectedValue({ message: "invalid access token", status: 401 });

    await expect(importMovements({ tenantId: acme.id })).rejects.toMatchObject({
      code: "MERCADOPAGO_TOKEN_INVALID",
      statusCode: 409,
    });
  });
});

describe("vincular un movimiento a una orden", () => {
  it("crea el cobro TRANSFER, salda la orden y deja el movimiento LINKED", async () => {
    const o = await order();
    const m = await movement(acme.id, o.total);

    const linked = await MovementModel.link({
      tenantId: acme.id,
      movementId: m.id,
      orderId: o.id,
      actorId: acmeAdmin.id,
    });

    expect(linked.paymentStatus).toBe("PAID_IN_FULL");
    expect(linked.transferConfirmedById).toBe(acmeAdmin.id);
    expect(linked.paymentConfirmedAt).not.toBeNull();

    const [payment] = await prisma.orderPayment.findMany({ where: { orderId: o.id } });
    expect(payment).toMatchObject({ kind: "PAYMENT", channel: "TRANSFER", amount: o.total });

    const after = await prisma.accountMovement.findUnique({ where: { id: m.id } });
    expect(after).toMatchObject({
      status: "LINKED",
      orderId: o.id,
      orderPaymentId: payment.id,
      linkedById: acmeAdmin.id,
    });
  });

  it("una transferencia parcial cobra lo suyo pero no sella la transferencia", async () => {
    const o = await order();
    const m = await movement(acme.id, o.total / 2);

    const linked = await MovementModel.link({
      tenantId: acme.id,
      movementId: m.id,
      orderId: o.id,
      actorId: acmeAdmin.id,
    });

    expect(linked.paymentStatus).toBe("DEPOSIT_PAID");
    expect(linked.transferConfirmedAt).toBeNull();
    expect(linked.paymentConfirmedAt).toBeNull();
  });

  it("con seña pendiente, la transferencia de la seña se anota como DEPOSIT", async () => {
    const draft = await order();
    const o = await prisma.order.update({
      where: { id: draft.id },
      data: { requiresDeposit: true, depositAmount: draft.total / 2 },
    });
    const m = await movement(acme.id, o.depositAmount);

    const linked = await MovementModel.link({
      tenantId: acme.id,
      movementId: m.id,
      orderId: o.id,
      actorId: acmeAdmin.id,
    });

    expect(linked.paymentStatus).toBe("DEPOSIT_PAID");
    expect(linked.depositConfirmedById).toBe(acmeAdmin.id);
    const [payment] = await prisma.orderPayment.findMany({ where: { orderId: o.id } });
    expect(payment.kind).toBe("DEPOSIT");
  });

  it("más plata de la que falta → 409 MOVEMENT_EXCEEDS_PENDING, sin tocar nada", async () => {
    const o = await order();
    const m = await movement(acme.id, o.total + 100);

    await expect(
      MovementModel.link({ tenantId: acme.id, movementId: m.id, orderId: o.id, actorId: acmeAdmin.id })
    ).rejects.toMatchObject({ code: "MOVEMENT_EXCEEDS_PENDING", statusCode: 409 });

    expect(await prisma.orderPayment.count({ where: { orderId: o.id } })).toBe(0);
    expect((await prisma.accountMovement.findUnique({ where: { id: m.id } })).status).toBe(
      "UNMATCHED"
    );
  });

  it("una orden que ya se confirmó a mano no cobra dos veces", async () => {
    const o = await order();
    await OrderModel.confirmTransfer({ tenantId: acme.id, orderId: o.id, confirmedById: acmeAdmin.id });
    const m = await movement(acme.id, o.total);

    await expect(
      MovementModel.link({ tenantId: acme.id, movementId: m.id, orderId: o.id, actorId: acmeAdmin.id })
    ).rejects.toMatchObject({ code: "MOVEMENT_EXCEEDS_PENDING" });
  });

  it("vincular dos veces el mismo movimiento → 409 MOVEMENT_NOT_LINKABLE", async () => {
    const [a, b] = [await order(), await order()];
    const m = await movement(acme.id, a.total);

    await MovementModel.link({ tenantId: acme.id, movementId: m.id, orderId: a.id, actorId: acmeAdmin.id });

    await expect(
      MovementModel.link({ tenantId: acme.id, movementId: m.id, orderId: b.id, actorId: acmeAdmin.id })
    ).rejects.toMatchObject({ code: "MOVEMENT_NOT_LINKABLE", statusCode: 409 });
  });

  it("dos vínculos simultáneos: uno gana y el otro no deja cobro colgado", async () => {
    const [a, b] = [await order(), await order()];
    const m = await movement(acme.id, a.total);

    const results = await Promise.allSettled([
      MovementModel.link({ tenantId: acme.id, movementId: m.id, orderId: a.id, actorId: acmeAdmin.id }),
      MovementModel.link({ tenantId: acme.id, movementId: m.id, orderId: b.id, actorId: acmeAdmin.id }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      await prisma.orderPayment.count({ where: { orderId: { in: [a.id, b.id] } } })
    ).toBe(1);
  });

  it("un movimiento de otro tenant → 404", async () => {
    const o = await order();
    const foreign = await movement(shopco.id, o.total);

    await expect(
      MovementModel.link({ tenantId: acme.id, movementId: foreign.id, orderId: o.id, actorId: acmeAdmin.id })
    ).rejects.toMatchObject({ code: "MOVEMENT_NOT_FOUND", statusCode: 404 });
  });

  it("con caja habilitada y sin turno abierto → 409, y el movimiento sigue en la bandeja", async () => {
    await prisma.tenantConfig.update({
      where: { tenantId: acme.id },
      data: { cashRegisterEnabled: true },
    });

    try {
      const o = await order();
      const m = await movement(acme.id, o.total);

      await expect(
        MovementModel.link({ tenantId: acme.id, movementId: m.id, orderId: o.id, actorId: acmeAdmin.id })
      ).rejects.toMatchObject({ code: "CASH_SESSION_NOT_OPEN", statusCode: 409 });

      expect(await prisma.orderPayment.count({ where: { orderId: o.id } })).toBe(0);
      expect((await prisma.accountMovement.findUnique({ where: { id: m.id } })).status).toBe(
        "UNMATCHED"
      );
    } finally {
      await prisma.tenantConfig.update({
        where: { tenantId: acme.id },
        data: { cashRegisterEnabled: false },
      });
    }
  });
});

describe("HTTP /movements", () => {
  it("sin sesión → 401", async () => {
    const res = await request(app).get("/movements");
    expect(res.status).toBe(401);
  });

  it("vincula por HTTP y el libro de la orden muestra de qué movimiento vino", async () => {
    const o = await order();
    const m = await movement(acme.id, o.total);

    const link = await request(app)
      .post(`/movements/${m.id}/link`)
      .set("Cookie", acmeCookie)
      .send({ orderId: o.id });

    expect(link.status).toBe(200);
    expect(link.body.order.paymentStatus).toBe("PAID_IN_FULL");

    const payments = await request(app).get(`/orders/${o.id}/payments`).set("Cookie", acmeCookie);
    expect(payments.body.payments[0].movement).toMatchObject({
      id: m.id,
      externalId: m.externalId,
    });
  });

  it("la bandeja filtra por estado y no devuelve el pago crudo", async () => {
    const m = await movement(acme.id, 1234);

    const res = await request(app)
      .get("/movements?status=UNMATCHED&limit=100")
      .set("Cookie", acmeCookie);

    expect(res.status).toBe(200);
    expect(res.body.items.every((item) => item.status === "UNMATCHED")).toBe(true);
    const item = res.body.items.find((i) => i.id === m.id);
    expect(item).toBeDefined();
    expect(item.raw).toBeUndefined();
  });

  it("ignorar y restaurar", async () => {
    const m = await movement(acme.id, 50);

    const ignored = await request(app)
      .post(`/movements/${m.id}/ignore`)
      .set("Cookie", acmeCookie)
      .send({ note: "transferencia personal" });
    expect(ignored.status).toBe(200);
    expect(ignored.body.movement).toMatchObject({ status: "IGNORED", ignoreNote: "transferencia personal" });

    const again = await request(app).post(`/movements/${m.id}/ignore`).set("Cookie", acmeCookie);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("MOVEMENT_WRONG_STATUS");

    const restored = await request(app).post(`/movements/${m.id}/restore`).set("Cookie", acmeCookie);
    expect(restored.status).toBe(200);
    expect(restored.body.movement).toMatchObject({ status: "UNMATCHED", ignoreNote: null });
  });

  it("el detalle sugiere primero la orden con el monto exacto", async () => {
    // Cantidades que ningún otro test usa: las órdenes de 1 unidad que quedaron
    // impagas más arriba también tendrían "monto exacto" contra un total de 1.
    const exact = await order({ quantity: 3 });
    const other = await order({ quantity: 5 });
    const m = await movement(acme.id, exact.total);

    const res = await request(app).get(`/movements/${m.id}`).set("Cookie", acmeCookie);

    expect(res.status).toBe(200);
    expect(res.body.candidates[0]).toMatchObject({
      order: { id: exact.id },
      reasons: ["AMOUNT_EXACT"],
    });
    // La de 5 unidades debe más de lo que entró, así que también es candidata,
    // pero sin el motivo de monto exacto.
    const second = res.body.candidates.find((c) => c.order.id === other.id);
    expect(second.reasons).not.toContain("AMOUNT_EXACT");
  });
});

describe("conectar la cuenta de MP desde la config", () => {
  const patch = (body) =>
    request(app).patch(`/tenant-config/${shopco.id}`).set("Cookie", cookieFor(shopco.users[0])).send(body);

  it("un token de usuario de prueba → 400 MERCADOPAGO_TEST_ACCOUNT", async () => {
    verifyMock.mockResolvedValue({ ok: false, rejected: true, testUser: true });

    const res = await patch({ mercadoPagoAccessToken: "APP_USR-prueba" });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("MERCADOPAGO_TEST_ACCOUNT");
  });

  it("un token que MP rechaza → 400 MERCADOPAGO_TOKEN_INVALID", async () => {
    verifyMock.mockResolvedValue({ ok: false, rejected: true, status: 401 });

    const res = await patch({ mercadoPagoAccessToken: "APP_USR-public-key" });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("MERCADOPAGO_TOKEN_INVALID");
  });

  it("algo que ni empieza con APP_USR- no llega a preguntarle a MP", async () => {
    const res = await patch({ mercadoPagoAccessToken: "TEST-123" });

    expect(res.status).toBe(400);
    expect(verifyMock).not.toHaveBeenCalled();
  });

  it("un token válido guarda la cuenta, cifra el token y no lo devuelve", async () => {
    verifyMock.mockResolvedValue({ ok: true, userId: "424242" });

    const res = await patch({ mercadoPagoAccessToken: "APP_USR-valido" });

    expect(res.status).toBe(200);
    expect(res.body.config.mercadoPagoUserId).toBe("424242");
    expect(res.body.config.mercadoPagoAccessToken).toBeUndefined();

    const stored = await prisma.tenantConfig.findUnique({ where: { tenantId: shopco.id } });
    expect(stored.mercadoPagoAccessToken).not.toBe("APP_USR-valido");
  });

  it("null desconecta: token y cuenta se van juntos", async () => {
    const res = await patch({ mercadoPagoAccessToken: null });

    expect(res.status).toBe(200);
    expect(res.body.config.mercadoPagoUserId).toBeNull();
    const stored = await prisma.tenantConfig.findUnique({ where: { tenantId: shopco.id } });
    expect(stored.mercadoPagoAccessToken).toBeNull();
  });
});
