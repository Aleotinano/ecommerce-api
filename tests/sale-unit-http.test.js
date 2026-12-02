import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { ProductModel } from "../modules/catalog/products/products.service.js";
import { seedTenants, cookieFor, bearerFor } from "./helpers.js";

let acme;
let acmeAdmin;
let jamonId;

beforeAll(async () => {
  ({ acme } = await seedTenants());
  acmeAdmin = acme.users.find((u) => u.role === "ADMIN");

  const jamon = await ProductModel.create({
    tenantId: acme.id,
    name: "Jamón crudo",
    type: "PRODUCTO",
    saleUnit: "KG",
    price: 24000,
    stock: 12,
  });
  jamonId = jamon.id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

// El contrato con el front: la unidad llega RESUELTA y plana, sin un objeto que haya
// que mapear. Los dos campos son aditivos — nada de lo que el front ya lee cambió.
describe("La unidad de venta viaja plana en las respuestas", () => {
  it("GET /store/products — catálogo público", async () => {
    const res = await request(app)
      .get("/store/products")
      .set("X-Tenant-Slug", acme.slug);

    expect(res.status).toBe(200);

    const jamon = res.body.find((p) => p.name === "Jamón crudo");
    expect(jamon.saleUnit).toBe("KG");
    expect(jamon.saleUnitLabel).toBe("kg");

    const resto = res.body.find((p) => p.name !== "Jamón crudo");
    expect(resto.saleUnit).toBe("UNIT");
    expect(resto.saleUnitLabel).toBe("u.");
  });

  it("GET /products — panel admin", async () => {
    const res = await request(app).get("/products").set("Cookie", cookieFor(acmeAdmin));

    expect(res.status).toBe(200);
    for (const product of res.body) {
      expect(typeof product.saleUnit).toBe("string");
      expect(typeof product.saleUnitLabel).toBe("string");
    }
  });

  // Este endpoint usa un `select` explícito sobre product, así que no hereda el campo
  // computado: es el que se olvida (ver modules/catalog/products/variants.service.js).
  it("GET /variants — el producto embebido también la trae", async () => {
    const res = await request(app).get("/variants").set("Cookie", cookieFor(acmeAdmin));

    expect(res.status).toBe(200);

    const delJamon = res.body.variants.find((v) => v.product.name === "Jamón crudo");
    expect(delJamon.product.saleUnit).toBe("KG");
    expect(delJamon.product.saleUnitLabel).toBe("kg");
  });
});

// Las respuestas CORTAS de confirmación devuelven una cantidad suelta, sin el bloque
// `product` de la línea. Sin la unidad, el toast de "agregado" dice "3" para 3 kg.
describe("Respuestas de confirmación del carrito", () => {
  let customerHeaders;

  beforeAll(() => {
    customerHeaders = { "X-Tenant-Slug": acme.slug, Authorization: bearerFor(acme.users.find((u) => u.role === "CUSTOMER")) };
  });

  it("POST /store/cart/:productId trae la unidad al lado de la cantidad", async () => {
    const res = await request(app)
      .post("/store/cart/" + jamonId)
      .set(customerHeaders)
      .send({});

    expect(res.status).toBe(201);
    expect(res.body.data.cantidad).toBe(1);
    expect(res.body.data.saleUnit).toBe("KG");
    expect(res.body.data.saleUnitLabel).toBe("kg");
  });

  it("PATCH /store/cart/:productId rotula la cantidad restante", async () => {
    await request(app).post("/store/cart/" + jamonId).set(customerHeaders).send({});

    const res = await request(app)
      .patch("/store/cart/" + jamonId)
      .set(customerHeaders)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.cantidadRestante).toBe(1);
    expect(res.body.saleUnit).toBe("KG");
    expect(res.body.saleUnitLabel).toBe("kg");
  });
});
