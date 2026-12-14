import { describe, it, expect, beforeAll, afterAll } from "vitest";

const prisma = (await import("../shared/infra/prisma.js")).default;
const { buildToolContext } = await import("../modules/_beta/chat/tools.js");
const { seedTenants, seedTenantConfig } = await import("./helpers.js");

let acme;
let singleProductId;
let multiProductId;

const whatsappChannel = (overrides = {}) => ({
  kind: "whatsapp",
  waId: "5491100000000",
  contactName: "Juan",
  history: [
    { role: "user", content: "hola, tenes la remera basica?" },
    { role: "assistant", content: "si! viene en negro M" },
  ],
  message: "dale, quiero 2",
  ...overrides,
});

const PICKUP_CASH = { fulfillmentMethod: "PICKUP", paymentMethod: "CASH" };

const ctxFor = (channel) =>
  buildToolContext({
    tenantId: acme.id,
    user: null,
    config: { showOutOfStock: true },
    channel,
  });

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id, { depositEnabled: true, depositPercentage: 50 });

  const singleVariantProduct = await prisma.product.findFirst({
    where: { tenantId: acme.id },
  });
  singleProductId = singleVariantProduct.id;

  // Producto con 2 variantes (mismo color, distinto talle) para el caso ambiguo.
  const multi = await prisma.product.create({
    data: {
      tenantId: acme.id,
      name: "Buzo",
      type: "PRODUCTO",
      variants: {
        create: [
          { tenantId: acme.id, attributes: { color: "negro", talle: "M" }, price: 12000, stock: 5, sku: "ACM-BUZ-NM" },
          { tenantId: acme.id, attributes: { color: "negro", talle: "L" }, price: 12000, stock: 5, sku: "ACM-BUZ-NL" },
        ],
      },
    },
  });
  multiProductId = multi.id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("createDraftOrder tool", () => {
  it("se ofrece en WhatsApp y NO en el chat web", () => {
    const wa = ctxFor(whatsappChannel());
    const web = ctxFor(null);

    expect(wa.tools.some((t) => t.name === "createDraftOrder")).toBe(true);
    expect(web.tools.some((t) => t.name === "createDraftOrder")).toBe(false);
  });

  it("no se ejecuta sin canal (web): devuelve error y no crea orden", async () => {
    const web = ctxFor(null);
    const res = await web.executeTool("createDraftOrder", {
      ...PICKUP_CASH,
      items: [{ productId: singleProductId, quantity: 1 }],
    });
    expect(res.error).toBeDefined();
    expect(res.created).toBeUndefined();
  });

  it("crea borrador BOT con seña y contexto resueltos server-side", async () => {
    const wa = ctxFor(whatsappChannel());
    const variant = await prisma.productVariant.findFirst({
      where: { productId: singleProductId },
    });

    const res = await wa.executeTool("createDraftOrder", {
      ...PICKUP_CASH,
      items: [{ productId: singleProductId, quantity: 2 }],
    });

    expect(res.created).toBe(true);
    expect(res.total).toBe(variant.price * 2);
    expect(res.requiereSena).toBe(true);
    expect(res.sena).toBe((variant.price * 2) / 2);

    const order = await prisma.order.findUnique({
      where: { id: res.pedido },
      include: { orderItems: true },
    });
    expect(order.origin).toBe("BOT");
    expect(order.userId).toBeNull();
    expect(order.paymentStatus).toBe("PENDING");
    expect(order.contactPhone).toBe("5491100000000");
    expect(order.contactName).toBe("Juan");
    expect(order.creationContext).toContain("Cliente: dale, quiero 2");
    expect(order.orderItems[0].quantity).toBe(2);
  });

  it("sin entrega o sin pago → pide preguntarlos, sin crear orden", async () => {
    const wa = ctxFor(whatsappChannel());
    const before = await prisma.order.count({ where: { tenantId: acme.id } });

    const res = await wa.executeTool("createDraftOrder", {
      items: [{ productId: singleProductId, quantity: 1 }],
      fulfillmentMethod: "PICKUP",
    });

    expect(res.error).toMatch(/c[oó]mo paga/i);
    expect(await prisma.order.count({ where: { tenantId: acme.id } })).toBe(before);
  });

  it("variante ambigua → pide precisar y no crea orden", async () => {
    const wa = ctxFor(whatsappChannel());
    const before = await prisma.order.count({ where: { tenantId: acme.id } });

    const res = await wa.executeTool("createDraftOrder", {
      ...PICKUP_CASH,
      items: [{ productId: multiProductId, quantity: 1 }],
    });

    expect(res.error).toMatch(/color|talle/i);
    const after = await prisma.order.count({ where: { tenantId: acme.id } });
    expect(after).toBe(before);
  });

  it("cantidad inválida → error, sin crear orden", async () => {
    const wa = ctxFor(whatsappChannel());
    const res = await wa.executeTool("createDraftOrder", {
      ...PICKUP_CASH,
      items: [{ productId: singleProductId, quantity: 0 }],
    });
    expect(res.error).toBeDefined();
    expect(res.created).toBeUndefined();
  });

  it("propaga la nota de línea (observación libre)", async () => {
    const wa = ctxFor(whatsappChannel());
    const res = await wa.executeTool("createDraftOrder", {
      ...PICKUP_CASH,
      items: [{ productId: singleProductId, quantity: 1, note: "sin nueces" }],
    });

    expect(res.created).toBe(true);
    const order = await prisma.order.findUnique({
      where: { id: res.pedido },
      include: { orderItems: true },
    });
    expect(order.orderItems[0].note).toBe("sin nueces");
  });

  it("misma variante + misma nota → mergea cantidades en una sola línea", async () => {
    const wa = ctxFor(whatsappChannel());
    const res = await wa.executeTool("createDraftOrder", {
      ...PICKUP_CASH,
      items: [
        { productId: singleProductId, quantity: 1, note: "sin nueces" },
        { productId: singleProductId, quantity: 2, note: "sin nueces" },
      ],
    });

    expect(res.created).toBe(true);
    const order = await prisma.order.findUnique({
      where: { id: res.pedido },
      include: { orderItems: true },
    });
    expect(order.orderItems).toHaveLength(1);
    expect(order.orderItems[0].quantity).toBe(3);
  });

  it("misma variante + notas distintas → NO mergea, quedan como filas separadas", async () => {
    const wa = ctxFor(whatsappChannel());
    const res = await wa.executeTool("createDraftOrder", {
      ...PICKUP_CASH,
      items: [
        { productId: singleProductId, quantity: 1, note: "sin nueces" },
        { productId: singleProductId, quantity: 1, note: "dedicatoria: Juan" },
      ],
    });

    expect(res.created).toBe(true);
    const order = await prisma.order.findUnique({
      where: { id: res.pedido },
      include: { orderItems: true },
    });
    expect(order.orderItems).toHaveLength(2);
    const notes = order.orderItems.map((it) => it.note).sort();
    expect(notes).toEqual(["dedicatoria: Juan", "sin nueces"]);
  });
});

describe("entrega y pago pactados por el bot", () => {
  beforeAll(async () => {
    await seedTenantConfig(acme.id, {
      paymentMethodsEnabled: ["CASH", "TRANSFER", "MIXED"],
      fulfillmentMethodsEnabled: ["PICKUP", "DELIVERY"],
    });
  });

  afterAll(async () => {
    await seedTenantConfig(acme.id, { paymentMethodsEnabled: [], fulfillmentMethodsEnabled: [] });
  });

  it("guarda retiro/envío, dirección y método de pago en la orden", async () => {
    const wa = ctxFor(whatsappChannel());
    const res = await wa.executeTool("createDraftOrder", {
      items: [{ productId: singleProductId, quantity: 1 }],
      fulfillmentMethod: "DELIVERY",
      addressText: "  Av. Siempre Viva 742  ",
      paymentMethod: "TRANSFER",
    });

    expect(res.created).toBe(true);
    const order = await prisma.order.findUnique({ where: { id: res.pedido } });
    expect(order.fulfillmentMethod).toBe("DELIVERY");
    expect(order.addressText).toBe("Av. Siempre Viva 742");
    expect(order.paymentMethod).toBe("TRANSFER");
    expect(order.deliveryFee).toBeNull();
  });

  it("retiro en el local no guarda dirección aunque el modelo la mande", async () => {
    const wa = ctxFor(whatsappChannel());
    const res = await wa.executeTool("createDraftOrder", {
      items: [{ productId: singleProductId, quantity: 1 }],
      fulfillmentMethod: "PICKUP",
      addressText: "Av. Siempre Viva 742",
      paymentMethod: "CASH",
    });

    const order = await prisma.order.findUnique({ where: { id: res.pedido } });
    expect(order.fulfillmentMethod).toBe("PICKUP");
    expect(order.addressText).toBeNull();
  });

  it.each([
    ["envío sin dirección", { fulfillmentMethod: "DELIVERY", paymentMethod: "CASH" }, /direccion/i],
    ["pago mixto, que necesita el desglose", { fulfillmentMethod: "PICKUP", paymentMethod: "MIXED" }, /pago/i],
    ["mercado pago, que necesita un link", { fulfillmentMethod: "PICKUP", paymentMethod: "MERCADOPAGO" }, /pago/i],
  ])("%s → error para el modelo, sin crear orden", async (_caso, extra, mensaje) => {
    const wa = ctxFor(whatsappChannel());
    const before = await prisma.order.count({ where: { tenantId: acme.id } });

    const res = await wa.executeTool("createDraftOrder", {
      items: [{ productId: singleProductId, quantity: 1 }],
      ...extra,
    });

    expect(res.error).toMatch(mensaje);
    expect(await prisma.order.count({ where: { tenantId: acme.id } })).toBe(before);
  });

  it("un método que el comercio no habilitó → error, sin crear orden", async () => {
    await seedTenantConfig(acme.id, { paymentMethodsEnabled: ["CASH"] });
    const wa = ctxFor(whatsappChannel());
    const before = await prisma.order.count({ where: { tenantId: acme.id } });

    const res = await wa.executeTool("createDraftOrder", {
      items: [{ productId: singleProductId, quantity: 1 }],
      fulfillmentMethod: "PICKUP",
      paymentMethod: "TRANSFER",
    });

    expect(res.error).toMatch(/no lo acepta/i);
    expect(await prisma.order.count({ where: { tenantId: acme.id } })).toBe(before);
    await seedTenantConfig(acme.id, { paymentMethodsEnabled: ["CASH", "TRANSFER", "MIXED"] });
  });
});

describe("previewOrder tool", () => {
  it("devuelve líneas, subtotal, total y seña calculados por el server, sin crear nada", async () => {
    const wa = ctxFor(whatsappChannel());
    const variant = await prisma.productVariant.findFirst({ where: { productId: singleProductId } });
    const product = await prisma.product.findUnique({ where: { id: singleProductId } });
    const before = await prisma.order.count({ where: { tenantId: acme.id } });

    const res = await wa.executeTool("previewOrder", {
      items: [{ productId: singleProductId, quantity: 2 }],
    });

    expect(res.lineas).toEqual([
      expect.objectContaining({
        producto: product.name,
        cantidad: 2,
        precioUnitario: variant.price,
        subtotal: variant.price * 2,
      }),
    ]);
    expect(res.total).toBe(variant.price * 2);
    expect(res.sena).toBe(variant.price);
    expect(await prisma.order.count({ where: { tenantId: acme.id } })).toBe(before);
  });

  it("no se ofrece en el chat web", () => {
    expect(ctxFor(null).tools.some((t) => t.name === "previewOrder")).toBe(false);
  });
});
