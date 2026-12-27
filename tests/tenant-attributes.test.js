import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { hashPassword } from "../shared/utils/password.js";
import { seedTenants, cookieFor } from "./helpers.js";
import { ProductModel } from "../modules/catalog/products/products.service.js";
import { VariantModel } from "../modules/catalog/products/variants.service.js";
import { TenantAttributeModel } from "../modules/tenants/tenant-attributes.service.js";
import { CategoryModel } from "../modules/catalog/categories/categories.service.js";

// Tenant nuevo SIN catálogo de atributos (el caso "mesa dulce" del onboarding).
let dulce;
let dulceAdmin;

async function createBareTenant({ slug, name, adminEmail, adminUsername }) {
  const password = await hashPassword("password123");
  return prisma.tenant.create({
    data: {
      slug,
      name,
      users: {
        create: [
          {
            username: adminUsername,
            email: adminEmail,
            password,
            role: "ADMIN",
            emailVerified: true,
          },
        ],
      },
    },
    include: { users: true },
  });
}

beforeAll(async () => {
  await seedTenants();

  dulce = await createBareTenant({
    slug: "dulce",
    name: "Mesa Dulce",
    adminUsername: "admin_dulce",
    adminEmail: "admin@dulce.com",
  });
  dulceAdmin = dulce.users[0];
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("PUT /tenant-attributes/:tenantId — lista editable del catálogo", () => {
  it("sin auth → 401", async () => {
    const res = await request(app)
      .put(`/tenant-attributes/${dulce.id}`)
      .send({ attributes: [{ key: "sabor", label: "Sabor" }] });
    expect(res.status).toBe(401);
  });

  it("define el catálogo del tenant (mesa dulce: sabor + tamaño)", async () => {
    const res = await request(app)
      .put(`/tenant-attributes/${dulce.id}`)
      .set("Cookie", cookieFor(dulceAdmin))
      .send({
        attributes: [
          { key: "sabor", label: "Sabor" },
          { key: "tamanio", label: "Tamaño" },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.attributes.map((a) => a.key)).toEqual(["sabor", "tamanio"]);
    expect(res.body.attributes[0]).toMatchObject({
      key: "sabor",
      label: "Sabor",
      type: "TEXT",
      position: 0,
    });
  });

  it("se puede renombrar, sumar, reordenar y quitar uno sin uso", async () => {
    const res = await request(app)
      .put(`/tenant-attributes/${dulce.id}`)
      .set("Cookie", cookieFor(dulceAdmin))
      .send({
        attributes: [
          { key: "relleno", label: "Relleno" },
          { key: "tamanio", label: "Tamaño de torta" },
          { key: "sabor", label: "Sabor" },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.attributes.map((a) => [a.key, a.label, a.position])).toEqual([
      ["relleno", "Relleno", 0],
      ["tamanio", "Tamaño de torta", 1],
      ["sabor", "Sabor", 2],
    ]);

    const back = await request(app)
      .put(`/tenant-attributes/${dulce.id}`)
      .set("Cookie", cookieFor(dulceAdmin))
      .send({
        attributes: [
          { key: "sabor", label: "Sabor" },
          { key: "tamanio", label: "Tamaño" },
        ],
      });
    expect(back.status).toBe(200);
    expect(back.body.attributes.map((a) => a.key)).toEqual(["sabor", "tamanio"]);
  });

  it("el tipo de un atributo existente no se puede cambiar → 400", async () => {
    const res = await request(app)
      .put(`/tenant-attributes/${dulce.id}`)
      .set("Cookie", cookieFor(dulceAdmin))
      .send({
        attributes: [
          { key: "sabor", label: "Sabor", type: "COLOR" },
          { key: "tamanio", label: "Tamaño" },
        ],
      });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("ATTRIBUTE_TYPE_IMMUTABLE");
  });

  it("key repetida en el mismo setup → 400", async () => {
    const fresh = await createBareTenant({
      slug: "dup-attrs",
      name: "Dup",
      adminUsername: "admin_dup",
      adminEmail: "admin@dup.com",
    });

    const res = await request(app)
      .put(`/tenant-attributes/${fresh.id}`)
      .set("Cookie", cookieFor(fresh.users[0]))
      .send({
        attributes: [
          { key: "sabor", label: "Sabor" },
          { key: "sabor", label: "Sabor otra vez" },
        ],
      });

    expect(res.status).toBe(400);
  });

  it("GET devuelve el catálogo ordenado por position", async () => {
    const res = await request(app).get(`/tenant-attributes/${dulce.id}`);
    expect(res.status).toBe(200);
    expect(res.body.attributes.map((a) => a.key)).toEqual(["sabor", "tamanio"]);
  });
});

describe("validación de attributes de variante contra el catálogo", () => {
  let torta;
  let tortas;

  beforeAll(async () => {
    tortas = await CategoryModel.create({ tenantId: dulce.id, name: "Tortas" });
    await CategoryModel.setAttributes({
      tenantId: dulce.id,
      id: tortas.id,
      attributeKeys: ["sabor", "tamanio"],
    });
    torta = await ProductModel.create({
      tenantId: dulce.id,
      name: "Torta de chocolate",
      type: "PRODUCTO",
      categoryId: tortas.id,
    });
  });

  it("producto sin categoría no admite atributos → ATTRIBUTE_NOT_IN_CATEGORY", async () => {
    const suelto = await ProductModel.create({
      tenantId: dulce.id,
      name: "Alfajor",
      type: "PRODUCTO",
    });
    await expect(
      VariantModel.createVariant({
        tenantId: dulce.id,
        productId: suelto.id,
        attributes: { sabor: "dulce de leche" },
        price: 100,
        stock: 1,
      })
    ).rejects.toMatchObject({ code: "ATTRIBUTE_NOT_IN_CATEGORY" });
  });

  it("key desconocida → UNKNOWN_ATTRIBUTE", async () => {
    await expect(
      VariantModel.createVariant({
        tenantId: dulce.id,
        productId: torta.id,
        attributes: { color: "rojo" },
        price: 100,
        stock: 1,
      })
    ).rejects.toMatchObject({ code: "UNKNOWN_ATTRIBUTE" });
  });

  it("crea la variante y normaliza las keys en el orden del catálogo", async () => {
    const variant = await VariantModel.createVariant({
      tenantId: dulce.id,
      productId: torta.id,
      // Keys desordenadas y con mayúsculas: deben salir normalizadas.
      attributes: { TAMANIO: "12 porciones", sabor: "chocolate" },
      price: 15000,
      stock: 3,
    });

    expect(Object.keys(variant.attributes)).toEqual(["sabor", "tamanio"]);
    expect(variant.attributes).toEqual({
      sabor: "chocolate",
      tamanio: "12 porciones",
    });
    expect(variant.isDefault).toBe(true);
  });

  it("atributo COLOR admite un nombre o un código", async () => {
    const paleta = await createBareTenant({
      slug: "paleta",
      name: "Paleta",
      adminUsername: "admin_paleta",
      adminEmail: "admin@paleta.com",
    });
    await TenantAttributeModel.replace({
      tenantId: paleta.id,
      attributes: [{ key: "color", label: "Color", type: "COLOR" }],
    });

    await expect(
      TenantAttributeModel.validateAttributes({
        tenantId: paleta.id,
        attributes: { color: "rojo" },
      })
    ).resolves.toEqual({ color: "rojo" });

    await expect(
      TenantAttributeModel.validateAttributes({
        tenantId: paleta.id,
        attributes: { color: "#A1B2C3" },
      })
    ).resolves.toEqual({ color: "#A1B2C3" });
  });
});

describe("atributos por categoría: mover un producto no borra sus valores", () => {
  let tortas;
  let bebidas;
  let torta;

  beforeAll(async () => {
    tortas = await prisma.categories.findFirst({ where: { tenantId: dulce.id, name: "Tortas" } });
    bebidas = await CategoryModel.create({ tenantId: dulce.id, name: "Bebidas" });
    torta = await ProductModel.create({
      tenantId: dulce.id,
      name: "Torta de frutilla",
      type: "PRODUCTO",
      categoryId: tortas.id,
      variants: [{ attributes: { sabor: "frutilla", tamanio: "8" }, price: 100, stock: 1 }],
    });
  });

  it("el detalle trae los valores que usan sus variantes", async () => {
    const detail = await CategoryModel.getById({ tenantId: dulce.id, id: tortas.id });
    expect(detail.attributeValues.sabor).toContainEqual({ value: "frutilla", variants: 1 });
    expect(detail.attributeValues.tamanio).toContainEqual({ value: "8", variants: 1 });
  });

  it("una subcategoría hereda los atributos de su madre", async () => {
    const mini = await CategoryModel.create({ tenantId: dulce.id, name: "Mini tortas", parentId: tortas.id });
    const detail = await CategoryModel.getById({ tenantId: dulce.id, id: mini.id });
    expect(detail.inheritedAttributeKeys).toEqual(["sabor", "tamanio"]);
    expect(detail.attributeKeys).toEqual([]);
  });

  it("sin confirmar → 409 ATTRIBUTE_VALUES_WILL_HIDE y no cambia nada", async () => {
    const res = await request(app)
      .patch(`/products/${torta.id}/category`)
      .set("Cookie", cookieFor(dulceAdmin))
      .send({ categoryId: bebidas.id });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ATTRIBUTE_VALUES_WILL_HIDE");
    const product = await prisma.product.findUnique({ where: { id: torta.id } });
    expect(product.categoryId).toBe(tortas.id);
  });

  it("confirmado, los valores se guardan aparte y vuelven al regresar", async () => {
    const moved = await request(app)
      .patch(`/products/${torta.id}/category`)
      .set("Cookie", cookieFor(dulceAdmin))
      .send({ categoryId: bebidas.id, confirmHide: true });
    expect(moved.status).toBe(200);
    let [variant] = await prisma.productVariant.findMany({ where: { productId: torta.id } });
    expect(variant.attributes).toEqual({});
    expect(variant.hiddenAttributes).toEqual({ sabor: "frutilla", tamanio: "8" });

    await request(app)
      .patch(`/products/${torta.id}/category`)
      .set("Cookie", cookieFor(dulceAdmin))
      .send({ categoryId: tortas.id });
    [variant] = await prisma.productVariant.findMany({ where: { productId: torta.id } });
    expect(variant.attributes).toEqual({ sabor: "frutilla", tamanio: "8" });
    expect(variant.hiddenAttributes).toEqual({});
  });

  it("quitarle a la categoría un atributo en uso pide confirmación", async () => {
    await expect(
      CategoryModel.setAttributes({ tenantId: dulce.id, id: tortas.id, attributeKeys: ["sabor"] })
    ).rejects.toMatchObject({ code: "ATTRIBUTE_VALUES_WILL_HIDE" });
  });

  it("crear un atributo desde la categoría lo suma al comercio y reusa uno con el mismo nombre", async () => {
    const res = await request(app)
      .put(`/categories/${bebidas.id}/attributes`)
      .set("Cookie", cookieFor(dulceAdmin))
      .send({ attributeKeys: [], newAttributes: [{ label: "Envase" }, { label: "sabor " }] });
    expect(res.status).toBe(200);
    expect(res.body.attributeKeys).toEqual(["sabor", "envase"]);

    await request(app)
      .put(`/categories/${bebidas.id}/attributes`)
      .set("Cookie", cookieFor(dulceAdmin))
      .send({ attributeKeys: ["sabor", "envase"], newAttributes: [{ label: "  tipo   de  vaso " }] });
    const vaso = await prisma.tenantAttribute.findFirst({ where: { tenantId: dulce.id, key: "tipo-de-vaso" } });
    expect(vaso.label).toBe("Tipo de vaso");
    const catalog = await prisma.tenantAttribute.findMany({ where: { tenantId: dulce.id } });
    expect(catalog.filter((attribute) => attribute.key === "envase")).toHaveLength(1);
    expect(catalog.filter((attribute) => attribute.key === "sabor")).toHaveLength(1);
  });

  it("no se puede quitar del catálogo un atributo que usa una categoría", async () => {
    const res = await request(app)
      .put(`/tenant-attributes/${dulce.id}`)
      .set("Cookie", cookieFor(dulceAdmin))
      .send({
        attributes: [
          { key: "sabor", label: "Sabor" },
          { key: "envase", label: "Envase" },
        ],
      });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("ATTRIBUTE_IN_USE");
    expect(res.body.error.details.categories).toEqual(["Tortas"]);
  });
});

describe("storefront: filtro y opciones por attributes", () => {
  it("GET /store/products?attributes= filtra por atributo de variante", async () => {
    const match = await request(app)
      .get("/store/products")
      .set("X-Tenant-Slug", "acme")
      .query({ attributes: JSON.stringify({ talle: "M" }) });

    expect(match.status).toBe(200);
    expect(match.body.some((p) => p.name === "Remera básica")).toBe(true);

    const noMatch = await request(app)
      .get("/store/products")
      .set("X-Tenant-Slug", "acme")
      .query({ attributes: JSON.stringify({ talle: "XXL" }) });

    expect(noMatch.status).toBe(200);
    expect(noMatch.body).toHaveLength(0);
  });

  it("attributes con JSON inválido → 400", async () => {
    const res = await request(app)
      .get("/store/products")
      .set("X-Tenant-Slug", "acme")
      .query({ attributes: "{no-es-json" });

    expect(res.status).toBe(400);
  });

  it("GET /store/products/options agrega valores por atributo del catálogo", async () => {
    const res = await request(app)
      .get("/store/products/options")
      .set("X-Tenant-Slug", "acme");

    expect(res.status).toBe(200);
    const byKey = Object.fromEntries(
      res.body.attributes.map((a) => [a.key, a])
    );
    expect(byKey.color).toMatchObject({ label: "Color", type: "TEXT" });
    expect(byKey.color.values).toContain("negro");
    expect(byKey.talle.values).toContain("M");
  });
});

describe("bot: desambiguación con los labels del catálogo", () => {
  it("createDraftOrder ambiguo pide los atributos del tenant (sabor/tamaño)", async () => {
    const { buildToolContext } = await import("../modules/_beta/chat/tools.js");

    const alfajores = await ProductModel.create({
      tenantId: dulce.id,
      name: "Alfajores",
      type: "PRODUCTO",
      categoryId: (await prisma.categories.findFirst({ where: { tenantId: dulce.id, name: "Tortas" } })).id,
      variants: [
        { attributes: { sabor: "maicena" }, price: 500, stock: 10 },
        { attributes: { sabor: "chocolate" }, price: 600, stock: 10 },
      ],
    });

    const { executeTool } = buildToolContext({
      tenantId: dulce.id,
      user: null,
      config: { showOutOfStock: true },
      channel: { kind: "whatsapp", waId: "549110000", history: [], message: "quiero alfajores" },
    });

    const res = await executeTool("createDraftOrder", {
      items: [{ productId: alfajores.id, quantity: 1 }],
      fulfillmentMethod: "PICKUP",
      paymentMethod: "CASH",
    });
    expect(res.error).toMatch(/sabor/);

    const ok = await executeTool("createDraftOrder", {
      items: [
        { productId: alfajores.id, quantity: 2, attributes: { sabor: "chocolate" } },
      ],
      fulfillmentMethod: "PICKUP",
      paymentMethod: "CASH",
    });
    expect(ok.created).toBe(true);
  });
});
