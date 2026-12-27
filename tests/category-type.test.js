import { describe, it, expect, beforeAll } from "vitest";
import request from "supertest";
import { app } from "../app.js";
import { ProductModel } from "../modules/catalog/products/products.service.js";
import { CategoryModel } from "../modules/catalog/categories/categories.service.js";
import { seedTenants, cookieFor } from "./helpers.js";

let acme;
let adminCookie;
let catProductos;
let catCombos;
let galleta;
let combo;

beforeAll(async () => {
  ({ acme } = await seedTenants());
  adminCookie = cookieFor(acme.users.find((u) => u.role === "ADMIN"));

  catProductos = await CategoryModel.create({ tenantId: acme.id, name: "Galletas (tipo)" });
  catCombos = await CategoryModel.create({
    tenantId: acme.id,
    name: "Combos (tipo)",
    type: "COMBO",
  });

  galleta = await ProductModel.create({
    tenantId: acme.id,
    name: "Galleta tipada",
    type: "PRODUCTO",
    categoryId: catProductos.id,
    variants: [{ price: 500, stock: 10 }],
  });
  combo = await ProductModel.create({
    tenantId: acme.id,
    name: "Combo tipado",
    type: "COMBO",
    price: 1500,
    categoryId: catCombos.id,
    comboCategoryOptions: [{ categoryId: catProductos.id, minQty: 2, maxQty: 2 }],
  });
});

describe("Categorías por tipo de producto", () => {
  it("sin tipo explícito la categoría nace PRODUCTO", () => {
    expect(catProductos.type).toBe("PRODUCTO");
    expect(catCombos.type).toBe("COMBO");
  });

  it("GET /categories?type filtra, y sin filtro devuelve todas", async () => {
    const combos = await request(app)
      .get("/categories?type=COMBO")
      .set("Cookie", adminCookie);
    expect(combos.status).toBe(200);
    expect(combos.body.every((c) => c.type === "COMBO")).toBe(true);
    expect(combos.body.map((c) => c.id)).toContain(catCombos.id);
    expect(combos.body.map((c) => c.id)).not.toContain(catProductos.id);

    const todas = await request(app).get("/categories").set("Cookie", adminCookie);
    const ids = todas.body.map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining([catCombos.id, catProductos.id]));
  });

  it("GET /categories/tree?type filtra el árbol", async () => {
    const res = await request(app)
      .get("/categories/tree?type=PRODUCTO")
      .set("Cookie", adminCookie);
    expect(res.status).toBe(200);
    expect(res.body.map((c) => c.id)).not.toContain(catCombos.id);
  });

  it("GET /categories/tree trae la cantidad de productos al día y los atributos, con los heredados", async () => {
    const hija = await CategoryModel.create({
      tenantId: acme.id,
      name: "Rellenas (tipo)",
      parentId: catProductos.id,
    });
    await request(app)
      .put(`/categories/${catProductos.id}/attributes`)
      .set("Cookie", adminCookie)
      .send({ attributeKeys: [], newAttributes: [{ label: "Glaseado" }] });

    const madre = async () => {
      const res = await request(app).get("/categories/tree").set("Cookie", adminCookie);
      return res.body.find((c) => c.id === catProductos.id);
    };
    expect(await madre()).toMatchObject({
      productCount: 1,
      attributeLabels: ["Glaseado"],
      children: [{ id: hija.id, productCount: 0, attributeLabels: ["Glaseado"] }],
    });

    const otra = await ProductModel.create({
      tenantId: acme.id,
      name: "Galleta recién sumada",
      type: "PRODUCTO",
      categoryId: hija.id,
      variants: [{ price: 500, stock: 1 }],
    });
    expect((await madre()).children[0].productCount).toBe(1);

    await ProductModel.delete({ tenantId: acme.id, id: otra.id });
    await CategoryModel.delete({ tenantId: acme.id, id: hija.id });
  });

  it("la tienda no recibe la cantidad ni los atributos en el árbol", async () => {
    const tree = await CategoryModel.getTree({ tenantId: acme.id, onlyActive: true });
    expect(tree[0]).not.toHaveProperty("productCount");
    expect(tree[0]).not.toHaveProperty("attributeLabels");
  });

  it("rechaza un tipo inválido en la query", async () => {
    const res = await request(app)
      .get("/categories?type=OTRO")
      .set("Cookie", adminCookie);
    expect(res.status).toBe(400);
  });

  it("un producto no entra en una categoría de combos, ni un combo en una de productos", async () => {
    await expect(
      ProductModel.create({
        tenantId: acme.id,
        name: "Galleta mal ubicada",
        type: "PRODUCTO",
        categoryId: catCombos.id,
        variants: [{ price: 500, stock: 1 }],
      })
    ).rejects.toMatchObject({ code: "CATEGORY_TYPE_MISMATCH" });

    await expect(
      ProductModel.assignCategory({ tenantId: acme.id, id: combo.id, categoryId: catProductos.id })
    ).rejects.toMatchObject({ code: "CATEGORY_TYPE_MISMATCH" });
  });

  it("la whitelist de un combo no admite categorías de combos", async () => {
    await expect(
      ProductModel.edit(
        { tenantId: acme.id, id: combo.id },
        { comboCategoryOptions: [{ categoryId: catCombos.id, minQty: 1, maxQty: 1 }] }
      )
    ).rejects.toMatchObject({ code: "CATEGORY_TYPE_MISMATCH" });
  });

  it("una subcategoría hereda el tipo del padre y no puede contradecirlo", async () => {
    const hija = await CategoryModel.create({
      tenantId: acme.id,
      name: "Combos para compartir (tipo)",
      parentId: catCombos.id,
    });
    expect(hija.type).toBe("COMBO");

    await expect(
      CategoryModel.create({
        tenantId: acme.id,
        name: "Hija contradictoria (tipo)",
        parentId: catCombos.id,
        type: "PRODUCTO",
      })
    ).rejects.toMatchObject({ code: "CATEGORY_TYPE_MISMATCH" });
  });

  it("no deja cambiar el tipo de una categoría en uso", async () => {
    const res = await request(app)
      .patch(`/categories/${catProductos.id}`)
      .set("Cookie", adminCookie)
      .send({ type: "COMBO" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CATEGORY_TYPE_IN_USE");
  });

  it("sí deja cambiar el tipo de una categoría vacía", async () => {
    const vacia = await CategoryModel.create({ tenantId: acme.id, name: "Vacía (tipo)" });
    const res = await request(app)
      .patch(`/categories/${vacia.id}`)
      .set("Cookie", adminCookie)
      .send({ type: "COMBO" });
    expect(res.status).toBe(200);
    expect(res.body.category.type).toBe("COMBO");
  });

  it("un servicio va en una categoría de servicios, y se lista aparte", async () => {
    const catServicios = await CategoryModel.create({
      tenantId: acme.id,
      name: "Peluquería (tipo)",
      type: "SERVICIO",
    });

    await expect(
      ProductModel.create({
        tenantId: acme.id,
        name: "Baño en categoría de productos",
        type: "SERVICIO",
        categoryId: catProductos.id,
        variants: [{ price: 8000 }],
      })
    ).rejects.toMatchObject({ code: "CATEGORY_TYPE_MISMATCH" });

    const bano = await ProductModel.create({
      tenantId: acme.id,
      name: "Baño tipado",
      type: "SERVICIO",
      categoryId: catServicios.id,
      variants: [{ price: 8000 }],
    });
    expect(bano.categoryId).toBe(catServicios.id);

    const res = await request(app)
      .get("/categories?type=SERVICIO")
      .set("Cookie", adminCookie);
    expect(res.body.map((c) => c.id)).toEqual([catServicios.id]);
  });

  it("cambiar el tipo de un producto exige que su categoría acompañe", async () => {
    await expect(
      ProductModel.edit({ tenantId: acme.id, id: galleta.id }, { type: "COMBO", price: 900 })
    ).rejects.toMatchObject({ code: "CATEGORY_TYPE_MISMATCH" });
  });
});
