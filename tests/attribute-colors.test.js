import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, cookieFor } from "./helpers.js";
import { ProductModel } from "../modules/catalog/products/products.service.js";
import { VariantModel } from "../modules/catalog/products/variants.service.js";
import { CategoryModel } from "../modules/catalog/categories/categories.service.js";

const MILITAR = "#4b5320";

let tenantId;
let admin;
let remeras;
let gorras;
let remera;

const colors = async (id) => {
  const { attributeValues } = await CategoryModel.getById({ tenantId, id });
  return attributeValues.color;
};

const save = (id, body) =>
  request(app).put(`/categories/${id}/attributes`).set("Cookie", cookieFor(admin)).send(body);

const variant = (color, tones, productId = remera.id) =>
  VariantModel.createVariant({
    tenantId,
    productId,
    attributes: { color },
    colors: tones,
    price: 100,
    stock: 1,
  });

beforeAll(async () => {
  const { acme } = await seedTenants();
  tenantId = acme.id;
  await prisma.tenantAttribute.deleteMany({ where: { tenantId, key: "color" } });
  admin = await prisma.user.findFirst({ where: { tenantId, role: "ADMIN" } });
  remeras = await CategoryModel.create({ tenantId, name: "Remeras con tono" });
  gorras = await CategoryModel.create({ tenantId, name: "Gorras con tono" });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("colores con nombre", () => {
  it("se crean con su tono; los de la paleta lo traen solos", async () => {
    const res = await save(remeras.id, {
      attributeKeys: [],
      newAttributes: [
        {
          label: "Color",
          type: "COLOR",
          values: ["Rojo", { value: "Verde militar", color: "#4B5320" }],
        },
      ],
    });
    expect(res.status).toBe(200);
    expect(await colors(remeras.id)).toEqual([
      { value: "Rojo", color: "#ef4444", variants: 0 },
      { value: "Verde militar", color: MILITAR, variants: 0 },
    ]);
  });

  it("un color propio sin tono se rechaza, en la categoría y en la variante", async () => {
    const res = await save(remeras.id, {
      attributeKeys: ["color"],
      attributeValues: [
        {
          key: "color",
          values: [
            { value: "Rojo", from: "Rojo" },
            { value: "Verde militar", from: "Verde militar" },
            { value: "Arena" },
          ],
        },
      ],
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_ATTRIBUTE_VALUE");

    remera = await ProductModel.create({
      tenantId,
      name: "Remera",
      type: "PRODUCTO",
      categoryId: remeras.id,
      variants: [{ attributes: { color: "rojo" }, price: 100, stock: 1 }],
    });
    expect(remera.variants[0].attributes).toEqual({ color: "Rojo" });
    await expect(variant("Arena")).rejects.toMatchObject({ code: "INVALID_ATTRIBUTE_VALUE" });
  });

  it("la variante suma un color nuevo con su tono, por HTTP", async () => {
    const res = await request(app)
      .post(`/variants/${remera.id}`)
      .set("Cookie", cookieFor(admin))
      .send({ attributes: { color: "Arena" }, colors: { color: "#D8C3A5" }, price: 100, stock: 1 });
    expect(res.status).toBe(201);
    expect(res.body.variant.colors).toEqual({ color: "#d8c3a5" });
    expect(await colors(remeras.id)).toContainEqual({
      value: "Arena",
      color: "#d8c3a5",
      variants: 1,
    });
  });

  it("un código toma el nombre de su tono", async () => {
    expect((await variant("#4B5320")).attributes.color).toBe("Verde militar");
    expect((await variant("#3b82f6")).attributes.color).toBe("Azul");
    expect((await variant("#0a0b0c")).attributes.color).toBe("#0a0b0c");
    expect(await colors(remeras.id)).toContainEqual({
      value: "#0a0b0c",
      color: "#0a0b0c",
      variants: 1,
    });
  });

  it("cambiar el tono no toca las variantes; renombrar conserva el tono", async () => {
    const list = await colors(remeras.id);
    const res = await save(remeras.id, {
      attributeKeys: ["color"],
      attributeValues: [
        {
          key: "color",
          values: list.map(({ value }) => ({
            value: value === "Arena" ? "Arena clara" : value,
            from: value,
            ...(value === "Rojo" ? { color: "#cc0000" } : {}),
          })),
        },
      ],
    });
    expect(res.status).toBe(200);
    const next = await colors(remeras.id);
    expect(next).toContainEqual({ value: "Rojo", color: "#cc0000", variants: 1 });
    expect(next).toContainEqual({ value: "Arena clara", color: "#d8c3a5", variants: 1 });
  });

  it("cada variante sale con el tono de su categoría, y las opciones con los suyos", async () => {
    await save(gorras.id, {
      attributeKeys: ["color"],
      attributeValues: [{ key: "color", values: [{ value: "Rojo", color: "#ff0000" }] }],
    });
    const gorra = await ProductModel.create({
      tenantId,
      name: "Gorra",
      type: "PRODUCTO",
      categoryId: gorras.id,
      variants: [{ attributes: { color: "Rojo" }, price: 100, stock: 1 }],
    });

    const products = await ProductModel.getAll({ tenantId, limit: 10, offset: 0 });
    const toneOf = (id) => products.find((p) => p.id === id).variants[0].colors;
    expect(toneOf(remera.id)).toEqual({ color: "#cc0000" });
    expect(toneOf(gorra.id)).toEqual({ color: "#ff0000" });

    const detail = await ProductModel.getById({ tenantId, id: gorra.id });
    expect(detail.variants[0].colors).toEqual({ color: "#ff0000" });

    const { attributes } = await ProductModel.getVariantOptions({ tenantId });
    expect(attributes.find((a) => a.key === "color").colors["Verde militar"]).toBe(MILITAR);
  });

  it("mover un producto lleva el tono a la lista de la categoría nueva", async () => {
    await ProductModel.edit(
      { tenantId, id: remera.id },
      { categoryId: gorras.id }
    );
    const list = await colors(gorras.id);
    expect(list).toContainEqual({ value: "Verde militar", color: MILITAR, variants: 1 });
    expect(list).toContainEqual({ value: "Rojo", color: "#ff0000", variants: 2 });
  });
});
