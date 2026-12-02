import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { ProductModel } from "../modules/catalog/products/products.service.js";
import { validateComboSelection } from "../modules/catalog/combos/combos.service.js";
import { SALE_UNITS } from "../shared/domain/sale-unit.js";
import { seedTenants, cookieFor, bearerFor } from "./helpers.js";

let acme;
let adminCookie;
let customerHeaders;
let jamon;
let remera;

beforeAll(async () => {
  ({ acme } = await seedTenants());
  adminCookie = cookieFor(acme.users.find((u) => u.role === "ADMIN"));
  customerHeaders = { "X-Tenant-Slug": acme.slug, Authorization: bearerFor(acme.users.find((u) => u.role === "CUSTOMER")) };

  jamon = await ProductModel.create({
    tenantId: acme.id,
    name: "Jamón crudo",
    type: "PRODUCTO",
    saleUnit: "KG",
    price: 24000,
    stock: 12,
  });

  remera = await ProductModel.create({
    tenantId: acme.id,
    name: "Remera lisa",
    type: "PRODUCTO",
    price: 18000,
    stock: 10,
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

// El motivo de fondo del cambio: 0,5 kg y 500 g eran el mismo peso escrito de dos
// formas, y con cantidad entera el sistema solo podía representar una de las dos.
describe("Una sola unidad canónica por dimensión", () => {
  it("el enum no ofrece sub-unidades", () => {
    expect(SALE_UNITS).toContain("KG");
    expect(SALE_UNITS).not.toContain("GRAM");
    expect(SALE_UNITS).not.toContain("MILLILITER");
    expect(SALE_UNITS).not.toContain("CENTIMETER");
  });
});

describe("Qué cantidad acepta cada producto", () => {
  it("un producto por kilo acepta decimales", async () => {
    const res = await request(app)
      .post("/orders")
      .set("Cookie", adminCookie)
      .send({ fulfillmentMethod: "PICKUP", paymentMethod: "CASH", contactName: "Mostrador", items: [{ productId: jamon.id, quantity: 1.5 }] });

    expect(res.status).toBe(201);
    expect(res.body.order.productos[0].cantidad).toBe(1.5);
  });

  it("un producto por unidad rechaza decimales", async () => {
    const res = await request(app)
      .post("/orders")
      .set("Cookie", adminCookie)
      .send({ fulfillmentMethod: "PICKUP", paymentMethod: "CASH", contactName: "Mostrador", items: [{ productId: remera.id, quantity: 2.5 }] });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_QUANTITY");
  });

  // El paso que viaja al front es una pista de UI. Una balanza no da múltiplos redondos
  // y esa venta de mostrador tiene que entrar igual.
  it("acepta una cantidad que NO es múltiplo del paso", async () => {
    const res = await request(app)
      .post("/orders")
      .set("Cookie", adminCookie)
      .send({ fulfillmentMethod: "PICKUP", paymentMethod: "CASH", contactName: "Mostrador", items: [{ productId: jamon.id, quantity: 1.37 }] });

    expect(res.status).toBe(201);
    expect(res.body.order.productos[0].cantidad).toBe(1.37);
  });

  it("rechaza más precisión que el gramo", async () => {
    const res = await request(app)
      .post("/orders")
      .set("Cookie", adminCookie)
      .send({ fulfillmentMethod: "PICKUP", paymentMethod: "CASH", contactName: "Mostrador", items: [{ productId: jamon.id, quantity: 1.3745 }] });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_QUANTITY");
  });
});

// Lo que de verdad hay que cubrir. Con cantidad entera `24000 * 3` era exacto; con 0.1
// da 2400.0000000000005, y hay nueve sitios que recalculan precio * cantidad. Si uno
// solo redondeara distinto que el total, los subtotales de una pantalla dejarían de
// sumar lo que se cobró.
describe("Precisión con cantidad fraccionada", () => {
  // 136 g a $24.000/kg. La multiplicación cruda da 3264.0000000000005 — este caso está
  // elegido a propósito: sin `lineSubtotal` el test falla, con él pasa.
  it("136 g a $24.000/kg dan 3264 exacto, no 3264.0000000000005", async () => {
    expect(24000 * 0.136, "el caso elegido tiene que derivar de verdad").not.toBe(3264);

    const res = await request(app)
      .post("/orders")
      .set("Cookie", adminCookie)
      .send({ fulfillmentMethod: "PICKUP", paymentMethod: "CASH", contactName: "Mostrador", items: [{ productId: jamon.id, quantity: 0.136 }] });

    expect(res.status).toBe(201);
    expect(res.body.order.total).toBe(3264);
    expect(res.body.order.productos[0].subtotal).toBe(3264);
  });

  it("el total es exactamente la suma de los subtotales que se muestran", async () => {
    const res = await request(app)
      .post("/orders")
      .set("Cookie", adminCookie)
      .send({
        fulfillmentMethod: "PICKUP",
        paymentMethod: "CASH",
        contactName: "Mostrador",
        items: [
          { productId: jamon.id, quantity: 0.136 },
          { productId: jamon.id, quantity: 0.101 },
          { productId: remera.id, quantity: 3 },
        ],
      });

    expect(res.status).toBe(201);

    const suma = res.body.order.productos.reduce((acc, p) => acc + p.subtotal, 0);
    expect(suma).toBe(res.body.order.total);
  });

  it("el detalle muestra el mismo total que la creación", async () => {
    const creada = await request(app)
      .post("/orders")
      .set("Cookie", adminCookie)
      .send({ fulfillmentMethod: "PICKUP", paymentMethod: "CASH", contactName: "Mostrador", items: [{ productId: jamon.id, quantity: 0.136 }] });

    const detalle = await request(app)
      .get("/orders/" + creada.body.order.id)
      .set("Cookie", adminCookie);

    expect(detalle.status).toBe(200);
    expect(detalle.body.order.total).toBe(creada.body.order.total);
    expect(detalle.body.order.productos[0].subtotal).toBe(creada.body.order.total);
  });
});

describe("saleUnitStep — de a cuánto suma el front", () => {
  it("viaja plano en el catálogo, distinto según la unidad", async () => {
    const res = await request(app)
      .get("/store/products")
      .set("X-Tenant-Slug", acme.slug);

    expect(res.status).toBe(200);
    expect(res.body.find((p) => p.name === "Jamón crudo").saleUnitStep).toBe(0.25);
    expect(res.body.find((p) => p.name === "Remera lisa").saleUnitStep).toBe(1);
  });
});

describe("PUT /store/cart/:productId — fijar la cantidad", () => {
  it("fija una cantidad fraccionada de un producto por kilo", async () => {
    await request(app).post("/store/cart/" + jamon.id).set(customerHeaders).send({});

    const res = await request(app)
      .put("/store/cart/" + jamon.id)
      .set(customerHeaders)
      .send({ quantity: 1.75 });

    expect(res.status).toBe(200);
    expect(res.body.cantidad).toBe(1.75);
    expect(res.body.saleUnitLabel).toBe("kg");
  });

  it("rechaza una cantidad fraccionada en un producto por unidad", async () => {
    await request(app).post("/store/cart/" + remera.id).set(customerHeaders).send({});

    const res = await request(app)
      .put("/store/cart/" + remera.id)
      .set(customerHeaders)
      .send({ quantity: 2.5 });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("INVALID_QUANTITY");
  });

  it("no deja fijar más que el stock", async () => {
    const res = await request(app)
      .put("/store/cart/" + jamon.id)
      .set(customerHeaders)
      .send({ quantity: 999 });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("INSUFFICIENT_STOCK");
  });

  it("cantidad 0 borra la línea — es lo que manda un input que se vacía", async () => {
    const res = await request(app)
      .put("/store/cart/" + jamon.id)
      .set(customerHeaders)
      .send({ quantity: 0 });

    expect(res.status).toBe(200);

    const carrito = await request(app).get("/store/cart").set(customerHeaders);
    expect(carrito.body.products.find((p) => p.product.id === jamon.id)).toBeUndefined();
  });
});

// La contención: un combo es siempre UNIT, y eso mantiene entera la división de
// `review.js` que reconstruye la selección por unidad de combo.
describe("Los combos siguen siendo enteros", () => {
  it("una selección de combo con cantidad fraccionada se rechaza", async () => {
    await expect(
      validateComboSelection({
        tenantId: acme.id,
        comboProductId: jamon.id,
        selection: [{ productId: remera.id, quantity: 0.5 }],
      })
    ).rejects.toMatchObject({ code: "COMBO_SELECTION_OUT_OF_RANGE" });
  });
});
