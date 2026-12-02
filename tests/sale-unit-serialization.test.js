import { describe, it, expect, beforeAll, afterAll } from "vitest";
import prisma from "../shared/infra/prisma.js";
import { seedTenants } from "./helpers.js";

// `saleUnitLabel` no es una columna: lo computa la extensión `result` de shared/infra/prisma.js.
// Que un campo computado sea enumerable —y por lo tanto sobreviva a `JSON.stringify`,
// que es como sale por `res.json()`— no está documentado por Prisma, es una propiedad
// del proxy que arma su runtime. Si un upgrade la cambia, quiero que rompa acá y no que
// el front se quede sin rótulo en silencio.

let tenant;

beforeAll(async () => {
  const { acme } = await seedTenants();
  tenant = acme;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("saleUnitLabel computado (extensión de shared/infra/prisma.js)", () => {
  it("viene resuelto y PLANO, no como objeto anidado", async () => {
    const product = await prisma.product.findFirst({ where: { tenantId: tenant.id } });

    expect(product.saleUnit).toBe("UNIT");
    expect(product.saleUnitLabel).toBe("u.");
  });

  it("sobrevive a JSON.stringify — es lo que hace res.json()", async () => {
    const product = await prisma.product.findFirst({ where: { tenantId: tenant.id } });
    const serialized = JSON.parse(JSON.stringify(product));

    expect(serialized.saleUnitLabel).toBe("u.");
  });

  it("sobrevive al spread, que es como lo remapean varios services", async () => {
    const product = await prisma.product.findFirst({ where: { tenantId: tenant.id } });

    expect({ ...product }.saleUnitLabel).toBe("u.");
  });

  // Es la forma en que el producto le llega al carrito (modules/cart/cart.service.js) y a las
  // órdenes (modules/orders/internal/query.js): anidado, nunca consultado directo.
  it("aparece en lecturas anidadas por include", async () => {
    const variant = await prisma.productVariant.findFirst({
      where: { tenantId: tenant.id },
      include: { product: true },
    });

    expect(variant.product.saleUnitLabel).toBe("u.");
  });

  // Documentado a propósito: un `select` es una lista cerrada. El día que alguien
  // escriba uno nuevo sobre Product y le falte el rótulo, este test le explica por qué.
  it("NO aparece si un select explícito no lo pide", async () => {
    const product = await prisma.product.findFirst({
      where: { tenantId: tenant.id },
      select: { id: true },
    });

    expect(product).not.toHaveProperty("saleUnitLabel");
    expect(product).not.toHaveProperty("saleUnit");
  });
});
