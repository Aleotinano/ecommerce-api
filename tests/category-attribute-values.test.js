import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, cookieFor } from "./helpers.js";
import { ProductModel } from "../modules/catalog/products/products.service.js";
import { VariantModel } from "../modules/catalog/products/variants.service.js";
import { CategoryModel } from "../modules/catalog/categories/categories.service.js";

let tenantId;
let admin;
let pastas;
let rellenas;
let sorrentinos;

const values = async (id, key) => {
  const { attributeValues } = await CategoryModel.getById({ tenantId, id });
  return attributeValues[key].map((entry) => entry.value);
};

const save = (id, body) =>
  request(app).put(`/categories/${id}/attributes`).set("Cookie", cookieFor(admin)).send(body);

const variant = (attributes, productId = sorrentinos.id) =>
  VariantModel.createVariant({ tenantId, productId, attributes, price: 100, stock: 1 });

beforeAll(async () => {
  const { acme } = await seedTenants();
  tenantId = acme.id;
  admin = await prisma.user.findFirst({ where: { tenantId, role: "ADMIN" } });
  pastas = await CategoryModel.create({ tenantId, name: "Pastas" });
  rellenas = await CategoryModel.create({ tenantId, name: "Rellenas", parentId: pastas.id });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("valores de los atributos de una categoría", () => {
  it("un atributo nuevo se crea con sus valores, en orden", async () => {
    const res = await save(pastas.id, {
      attributeKeys: [],
      newAttributes: [
        { label: "Relleno", values: ["Ricota", "Verdura"] },
        { label: "Caja", values: ["Chica"] },
      ],
    });
    expect(res.status).toBe(200);
    expect(await values(pastas.id, "relleno")).toEqual(["Ricota", "Verdura"]);
  });

  it("la subcategoría usa la lista de su madre y no la edita", async () => {
    expect(await values(rellenas.id, "relleno")).toEqual(["Ricota", "Verdura"]);
    const res = await save(rellenas.id, {
      attributeKeys: [],
      attributeValues: [{ key: "relleno", values: [{ value: "Calabaza" }] }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("ATTRIBUTE_NOT_IN_CATEGORY");
  });

  it("la variante toma la escritura de la lista, y un valor nuevo se suma a la madre", async () => {
    sorrentinos = await ProductModel.create({
      tenantId,
      name: "Sorrentinos",
      type: "PRODUCTO",
      categoryId: rellenas.id,
      variants: [
        { attributes: { relleno: " ricota", caja: "chica" }, price: 100, stock: 1 },
        { attributes: { relleno: "Hongos", caja: "Chica" }, price: 100, stock: 1 },
        { attributes: { relleno: "hongos", caja: "Grande" }, price: 100, stock: 1 },
      ],
    });
    expect(sorrentinos.variants.map((v) => v.attributes)).toEqual([
      { relleno: "Ricota", caja: "Chica" },
      { relleno: "Hongos", caja: "Chica" },
      { relleno: "Hongos", caja: "Grande" },
    ]);
    const created = await variant({ relleno: "VERDURA", caja: "Grande" });
    expect(created.attributes.relleno).toBe("Verdura");
    expect(await values(pastas.id, "relleno")).toEqual(["Ricota", "Verdura", "Hongos"]);
    expect(await values(pastas.id, "caja")).toEqual(["Chica", "Grande"]);
  });

  it("dice cuántas variantes usan cada valor", async () => {
    const { attributeValues } = await CategoryModel.getById({ tenantId, id: pastas.id });
    expect(attributeValues.relleno).toEqual([
      { value: "Ricota", variants: 1 },
      { value: "Verdura", variants: 1 },
      { value: "Hongos", variants: 2 },
    ]);
  });

  it("renombrar (también intercambiar) actualiza variantes y promos", async () => {
    const promo = await ProductModel.create({
      tenantId,
      name: "Promo sorrentinos",
      type: "COMBO",
      price: 500,
      comboOptions: [
        {
          allowedProductId: sorrentinos.id,
          allowedAttributes: { relleno: ["Ricota", "Hongos"] },
          minQty: 1,
          maxQty: 1,
        },
      ],
    });

    const res = await save(pastas.id, {
      attributeKeys: ["relleno", "caja"],
      attributeValues: [
        {
          key: "relleno",
          values: [
            { value: "Verdura", from: "Ricota" },
            { value: "Ricota", from: "Verdura" },
            { value: "Hongos de pino", from: "Hongos" },
          ],
        },
      ],
    });
    expect(res.status).toBe(200);

    const variants = await prisma.productVariant.findMany({
      where: { productId: sorrentinos.id },
      orderBy: { id: "asc" },
    });
    expect(variants.map((v) => v.attributes.relleno)).toEqual([
      "Verdura",
      "Hongos de pino",
      "Hongos de pino",
      "Ricota",
    ]);
    const rule = await prisma.comboAllowedProduct.findFirst({ where: { comboProductId: promo.id } });
    expect(rule.allowedAttributes).toEqual({ relleno: ["Verdura", "Hongos de pino"] });
  });

  it("un valor en uso no se quita; uno sin uso sí", async () => {
    const list = (await values(pastas.id, "caja")).map((value) => ({ value, from: value }));
    const inUse = await save(pastas.id, {
      attributeKeys: ["relleno", "caja"],
      attributeValues: [{ key: "caja", values: list.slice(1) }],
    });
    expect(inUse.status).toBe(409);
    expect(inUse.body.error).toMatchObject({
      code: "ATTRIBUTE_VALUE_IN_USE",
      details: { value: "Chica", variants: 2 },
    });

    await save(pastas.id, {
      attributeKeys: ["relleno", "caja"],
      attributeValues: [{ key: "caja", values: [...list, { value: "Familiar" }] }],
    });
    expect(await values(pastas.id, "caja")).toEqual(["Chica", "Grande", "Familiar"]);
    await save(pastas.id, {
      attributeKeys: ["relleno", "caja"],
      attributeValues: [{ key: "caja", values: list }],
    });
    expect(await values(pastas.id, "caja")).toEqual(["Chica", "Grande"]);
  });

  it("rechaza repetidos, listas viejas y colores inválidos", async () => {
    const repeated = await save(pastas.id, {
      attributeKeys: ["relleno", "caja"],
      attributeValues: [
        {
          key: "caja",
          values: [
            { value: "Chica", from: "Chica" },
            { value: "Grande", from: "Grande" },
            { value: "gránde" },
          ],
        },
      ],
    });
    expect(repeated.body.error.code).toBe("DUPLICATE_ATTRIBUTE_VALUE");

    const stale = await save(pastas.id, {
      attributeKeys: ["relleno", "caja"],
      attributeValues: [{ key: "caja", values: [{ value: "Mediana", from: "Enorme" }] }],
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("ATTRIBUTE_VALUES_STALE");

    const color = await save(pastas.id, {
      attributeKeys: ["relleno", "caja"],
      newAttributes: [{ label: "Tono", type: "COLOR", values: ["Verde militar"] }],
    });
    expect(color.status).toBe(400);
    expect(await prisma.tenantAttribute.count({ where: { tenantId, key: "tono" } })).toBe(0);
  });

  it("nombre y orden de los atributos se guardan en la misma llamada", async () => {
    const res = await save(pastas.id, {
      attributeKeys: ["relleno", "caja"],
      labels: [{ key: "caja", label: "envase" }],
      attributeOrder: ["caja", "relleno"],
    });
    expect(res.status).toBe(200);
    expect(res.body.attributeKeys).toEqual(["caja", "relleno"]);
    const caja = await prisma.tenantAttribute.findFirst({ where: { tenantId, key: "caja" } });
    expect(caja.label).toBe("Envase");

    const repeated = await save(pastas.id, {
      attributeKeys: ["relleno", "caja"],
      labels: [{ key: "caja", label: "Relleno" }],
    });
    expect(repeated.body.error.code).toBe("DUPLICATE_ATTRIBUTE");
  });

  it("crear uno con el nombre viejo de un atributo renombrado no lo confunde con él", async () => {
    const res = await save(pastas.id, {
      attributeKeys: ["relleno", "caja"],
      newAttributes: [{ label: "Caja" }],
    });
    expect(res.status).toBe(200);
    expect(res.body.attributeKeys).toEqual(["caja", "relleno", "caja-2"]);
  });

  it("mover un producto suma sus valores a la lista de la categoría nueva", async () => {
    const congelados = await CategoryModel.create({ tenantId, name: "Congelados" });
    await save(congelados.id, {
      attributeKeys: ["relleno", "caja"],
      attributeValues: [{ key: "relleno", values: [{ value: "Calabaza" }] }],
    });
    await ProductModel.assignCategory({
      tenantId,
      id: sorrentinos.id,
      categoryId: congelados.id,
    });
    expect(await values(congelados.id, "relleno")).toEqual([
      "Calabaza",
      "Verdura",
      "Hongos de pino",
      "Ricota",
    ]);
  });

  it("si la categoría deja y vuelve a usar un atributo, vuelve con su lista", async () => {
    const congelados = await prisma.categories.findFirst({ where: { tenantId, name: "Congelados" } });
    await save(congelados.id, { attributeKeys: ["caja"], confirmHide: true });
    await save(congelados.id, { attributeKeys: ["relleno", "caja"] });
    expect(await values(congelados.id, "relleno")).toEqual([
      "Calabaza",
      "Verdura",
      "Hongos de pino",
      "Ricota",
    ]);
  });
});
