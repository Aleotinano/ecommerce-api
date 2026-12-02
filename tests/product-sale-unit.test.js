import { describe, it, expect, beforeAll, afterAll } from "vitest";
import prisma from "../shared/infra/prisma.js";
import { ProductModel } from "../modules/catalog/products/products.service.js";
import { createProduct, updateProduct } from "../modules/catalog/products/products.schema.js";
import { seedTenants } from "./helpers.js";

let tenant;

beforeAll(async () => {
  const { acme } = await seedTenants();
  tenant = acme;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("ProductModel.create — unidad de venta", () => {
  it("sin saleUnit → UNIT, que es lo que hacían todos antes de la columna", async () => {
    const product = await ProductModel.create({
      tenantId: tenant.id,
      name: "Torta entera",
      type: "PRODUCTO",
      variants: [{ price: 8000, stock: 5 }],
    });

    expect(product.saleUnit).toBe("UNIT");
    expect(product.saleUnitLabel).toBe("u.");
  });

  it("con saleUnit → persiste y vuelve con el rótulo resuelto", async () => {
    const product = await ProductModel.create({
      tenantId: tenant.id,
      name: "Jamón crudo",
      type: "PRODUCTO",
      saleUnit: "KG",
      variants: [{ price: 24000, stock: 12 }],
    });

    expect(product.saleUnit).toBe("KG");
    expect(product.saleUnitLabel).toBe("kg");
  });

  it("un COMBO nace UNIT aunque le manden otra cosa por el costado del Zod", async () => {
    const combo = await ProductModel.create({
      tenantId: tenant.id,
      name: "Combo picada",
      type: "COMBO",
      price: 30000,
      saleUnit: "KG",
      comboMinItems: 1,
      comboMaxItems: 2,
    });

    expect(combo.saleUnit).toBe("UNIT");
  });
});

describe("ProductModel.edit — unidad de venta", () => {
  it("cambiar la unidad NO convierte precio ni stock", async () => {
    const product = await ProductModel.create({
      tenantId: tenant.id,
      name: "Queso cremoso",
      type: "PRODUCTO",
      saleUnit: "KG",
      variants: [{ price: 18000, stock: 7 }],
    });

    const edited = await ProductModel.edit(
      { tenantId: tenant.id, id: product.id },
      { saleUnit: "UNIT" }
    );

    expect(edited.saleUnit).toBe("UNIT");
    // Precio y stock son datos CARGADOS, no derivados. Desde que el enum tiene una sola
    // unidad por dimensión ni siquiera existe un par con factor de conversión (no hay
    // GRAM), así que "cambiar la unidad" es siempre corregir una carga, no reexpresarla.
    expect(edited.variants[0].price).toBe(18000);
    expect(edited.variants[0].stock).toBe(7);
  });

  it("PRODUCTO(KG) → COMBO resetea la unidad a UNIT", async () => {
    const product = await ProductModel.create({
      tenantId: tenant.id,
      name: "Fiambre que se vuelve combo",
      type: "PRODUCTO",
      saleUnit: "KG",
      variants: [{ price: 12000, stock: 3 }],
    });

    const edited = await ProductModel.edit(
      { tenantId: tenant.id, id: product.id },
      { type: "COMBO", price: 20000, comboMinItems: 1, comboMaxItems: 2 }
    );

    expect(edited.type).toBe("COMBO");
    expect(edited.saleUnit).toBe("UNIT");
  });

  it("mandarle saleUnit a un COMBO sin declarar type se ignora en silencio", async () => {
    const combo = await ProductModel.create({
      tenantId: tenant.id,
      name: "Combo que no se pesa",
      type: "COMBO",
      price: 15000,
      comboMinItems: 1,
      comboMaxItems: 2,
    });

    const edited = await ProductModel.edit(
      { tenantId: tenant.id, id: combo.id },
      { saleUnit: "KG" }
    );

    expect(edited.saleUnit).toBe("UNIT");
  });
});

describe("Validación de entrada", () => {
  it("rechaza una unidad fuera del enum", () => {
    const result = createProduct.safeParse({
      name: "x",
      type: "PRODUCTO",
      price: 10,
      stock: 1,
      saleUnit: "KILOS",
    });

    expect(result.success).toBe(false);
    expect(result.error.issues[0].path).toEqual(["saleUnit"]);
  });

  // Mismo criterio que `stock`, que rechaza incluso `stock: 0`: si el campo no aplica,
  // mandarlo es ruido, y aceptar "UNIT" invitaría a un front que lo manda siempre.
  it("rechaza saleUnit en un COMBO, incluso valiendo UNIT", () => {
    for (const saleUnit of ["KG", "UNIT"]) {
      const result = createProduct.safeParse({
        name: "x",
        type: "COMBO",
        price: 10,
        comboMinItems: 1,
        comboMaxItems: 2,
        saleUnit,
      });

      expect(result.success, `saleUnit: ${saleUnit}`).toBe(false);
    }
  });

  it("updateProduct rechaza saleUnit cuando el type declarado es COMBO", () => {
    expect(updateProduct.safeParse({ type: "COMBO", saleUnit: "KG" }).success).toBe(false);
    expect(updateProduct.safeParse({ type: "PRODUCTO", saleUnit: "LITER" }).success).toBe(true);
  });
});

// El Zod y el service son la primera y la segunda línea; esta es la tercera, y es la
// única que cubre un seed o un script que escriba en la base sin pasar por ninguna.
describe("CHECK de la base", () => {
  it("Postgres rechaza un COMBO que no sea UNIT", async () => {
    await expect(
      prisma.product.create({
        data: {
          tenantId: tenant.id,
          name: "Combo ilegal",
          type: "COMBO",
          price: 1000,
          saleUnit: "KG",
        },
      })
    ).rejects.toThrow(/Product_combo_sale_unit_check/);
  });
});
