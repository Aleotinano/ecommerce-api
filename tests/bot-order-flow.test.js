import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// El modelo es un guion: lo que se prueba es todo lo demás (historial, tools,
// pricing y la orden), sin gastar tokens.
const { runTurnMock } = vi.hoisted(() => ({ runTurnMock: vi.fn() }));
vi.mock("../shared/llm/providers/gemini.js", () => ({
  geminiProvider: { model: "test-model", generate: vi.fn(), runTurn: runTurnMock },
}));

const prisma = (await import("../shared/infra/prisma.js")).default;
const { getRedis } = await import("../shared/infra/redis.js");
const { tenantNs } = await import("../shared/infra/cache.js");
const { WhatsappModel } = await import("../modules/_beta/whatsapp/index.js");
const { seedTenants, seedTenantConfig } = await import("./helpers.js");

const WA_ID = "5491100000099";
let acme;
let productId;
let price;

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id, {
    paymentMethodsEnabled: ["CASH", "TRANSFER"],
    fulfillmentMethodsEnabled: ["PICKUP", "DELIVERY"],
  });
  const variant = await prisma.productVariant.findFirst({ where: { tenantId: acme.id } });
  productId = variant.productId;
  price = variant.price;
  await getRedis()?.del(`${tenantNs(acme.id)}:wa:hist:${WA_ID}`);
});

afterAll(async () => {
  await getRedis()?.del(`${tenantNs(acme.id)}:wa:hist:${WA_ID}`);
  await prisma.$disconnect();
});

const usage = { inputTokens: 100, outputTokens: 10 };
const say = (text) => ({ text, toolCalls: [], usage });
const call = (name, args) => ({ text: null, toolCalls: [{ name, args }], usage });

describe("pedido por WhatsApp de punta a punta", () => {
  it("resume con el total del server, confirma y deja la orden BOT completa", async () => {
    const send = vi.fn().mockResolvedValue(true);
    const items = [{ productId, quantity: 2 }];

    runTurnMock
      .mockResolvedValueOnce(call("previewOrder", { items }))
      .mockResolvedValueOnce(say("Son 2 remeras. ¿Te lo confirmo?"));

    const first = await WhatsappModel.handleMessage({
      tenantId: acme.id,
      waId: WA_ID,
      text: "quiero 2 remeras, las retiro y pago en efectivo",
      profileName: "Ana",
      send,
    });

    const preview = runTurnMock.mock.calls[1][0].messages.find((m) => m.role === "tool");
    expect(preview.results[0].response.total).toBe(price * 2);
    expect(first.usage).toEqual({ calls: 2, inputTokens: 200, outputTokens: 20 });

    runTurnMock
      .mockResolvedValueOnce(
        call("createDraftOrder", { items, fulfillmentMethod: "PICKUP", paymentMethod: "CASH" })
      )
      .mockResolvedValueOnce(say("Listo, quedó registrado."));

    await WhatsappModel.handleMessage({
      tenantId: acme.id,
      waId: WA_ID,
      text: "si",
      profileName: "Ana",
      send,
    });

    // El segundo mensaje llega con el primer turno en el historial de Redis.
    const secondTurn = runTurnMock.mock.calls[2][0].messages;
    expect(secondTurn.map((m) => m.content)).toContain("Son 2 remeras. ¿Te lo confirmo?");

    const created = runTurnMock.mock.calls[3][0].messages.find((m) => m.role === "tool")
      .results[0].response;
    expect(created.created).toBe(true);

    const order = await prisma.order.findUnique({ where: { id: created.pedido } });
    expect(order).toMatchObject({
      tenantId: acme.id,
      origin: "BOT",
      status: "NEW",
      total: price * 2,
      fulfillmentMethod: "PICKUP",
      paymentMethod: "CASH",
      contactPhone: WA_ID,
      contactName: "Ana",
    });
    expect(order.creationContext).toContain("Cliente: si");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("si el modelo falla, el cliente recibe el aviso pero no entra al historial", async () => {
    const waId = "5491100000098";
    const key = `${tenantNs(acme.id)}:wa:hist:${waId}`;
    await getRedis()?.del(key);
    const send = vi.fn().mockResolvedValue(true);

    runTurnMock.mockRejectedValueOnce(new Error("Gemini 503"));
    const failed = await WhatsappModel.handleMessage({
      tenantId: acme.id,
      waId,
      text: "tienen remeras?",
      send,
    });

    expect(failed.failed).toBe(true);
    expect(send).toHaveBeenCalledWith(expect.stringMatching(/no puedo procesar/i));

    runTurnMock.mockResolvedValueOnce(say("Sí, tenemos."));
    await WhatsappModel.handleMessage({ tenantId: acme.id, waId, text: "tienen remeras?", send });

    const contents = runTurnMock.mock.lastCall[0].messages.map((m) => m.content);
    expect(contents).toEqual(["tienen remeras?"]);
    await getRedis()?.del(key);
  });
});
