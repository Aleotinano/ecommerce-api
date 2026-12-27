import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, cookieFor } from "./helpers.js";
import { priceItems } from "../modules/orders/lib/pricing.js";

// Un producto está disponible en la tienda si está activo y su categoría se ve
// (activa, con toda la cadena de padres activa) o no tiene categoría. Apagar
// «Desayunos» saca los desayunos de la carta, del carrito y del checkout.
let acme;
let adminCookie;
let desayunos;
const productos = {};

async function crearProducto({ name, categoryId = null, isActive = true }) {
  return prisma.product.create({
    data: {
      tenantId: acme.id,
      name,
      type: "PRODUCTO",
      categoryId,
      isActive,
      variants: {
        create: [{ tenantId: acme.id, price: 1000, stock: 10, sku: `SKU-${name}`, isDefault: true }],
      },
    },
    include: { variants: true },
  });
}

function store(method, path) {
  return request(app)[method](path).set("X-Tenant-Slug", acme.slug);
}

async function nombresEnLaTienda() {
  const res = await store("get", "/store/products?limit=100");
  expect(res.status).toBe(200);
  return res.body.map((p) => p.name);
}

beforeAll(async () => {
  ({ acme } = await seedTenants());
  adminCookie = cookieFor(acme.users.find((u) => u.role === "ADMIN"));

  desayunos = await prisma.categories.create({
    data: { tenantId: acme.id, name: "Desayunos" },
  });
  productos.medialuna = await crearProducto({ name: "Medialuna", categoryId: desayunos.id });
  productos.sinCategoria = await crearProducto({ name: "Agua" });
  productos.inactivo = await crearProducto({ name: "Discontinuado", isActive: false });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("un producto desactivado no existe en la tienda", () => {
  it("GET /store/products/:id → 404 (antes lo devolvía igual)", async () => {
    const res = await store("get", `/store/products/${productos.inactivo.id}`);

    expect(res.status).toBe(404);
  });

  it("el panel lo sigue viendo", async () => {
    const res = await request(app)
      .get(`/products/${productos.inactivo.id}`)
      .set("Cookie", adminCookie);

    expect(res.status).toBe(200);
  });
});

describe("apagar una categoría apaga sus productos en la tienda", () => {
  it("con la categoría activa, la medialuna se ve", async () => {
    expect(await nombresEnLaTienda()).toEqual(expect.arrayContaining(["Medialuna", "Agua"]));
  });

  it("apagada desde el panel, desaparece del listado (aunque estuviera en cache)", async () => {
    const res = await request(app)
      .patch(`/categories/${desayunos.id}`)
      .set("Cookie", adminCookie)
      .send({ isActive: false });
    expect(res.status).toBe(200);

    const nombres = await nombresEnLaTienda();
    expect(nombres).not.toContain("Medialuna");
    // Un producto sin categoría no se ve afectado: el filtro no puede ser un NOT IN.
    expect(nombres).toContain("Agua");
  });

  it("el detalle da 404", async () => {
    const res = await store("get", `/store/products/${productos.medialuna.id}`);

    expect(res.status).toBe(404);
  });

  it("no se puede agregar al carrito", async () => {
    const res = await store("post", `/store/cart/${productos.medialuna.id}`).send({});

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("PRODUCT_NOT_AVAILABLE");
  });

  it("y si ya estaba en un carrito, el checkout la rechaza", async () => {
    const items = [
      { productId: productos.medialuna.id, variantId: productos.medialuna.variants[0].id, quantity: 1 },
    ];

    await expect(priceItems(prisma, acme.id, items)).rejects.toMatchObject({
      code: "PRODUCT_NOT_AVAILABLE",
    });
  });

  it("el panel la sigue listando", async () => {
    const res = await request(app)
      .get("/products?limit=100")
      .set("Cookie", adminCookie);
    const lista = res.body.products ?? res.body;

    expect(JSON.stringify(lista)).toContain("Medialuna");
  });
});

describe("showOutOfStock decide si la tienda lista los agotados", () => {
  const setConfig = (data) =>
    request(app).patch(`/tenant-config/${acme.id}`).set("Cookie", adminCookie).send(data);

  beforeAll(async () => {
    const agotado = await crearProducto({ name: "Agotado" });
    await prisma.productVariant.updateMany({
      where: { productId: agotado.id },
      data: { stock: 0 },
    });
    await prisma.product.create({
      data: { tenantId: acme.id, name: "Combo sin stock propio", type: "COMBO", price: 500 },
    });
    productos.agotado = agotado;
  });

  it("prendido, el agotado se lista", async () => {
    expect((await setConfig({ showOutOfStock: true })).status).toBe(200);
    expect(await nombresEnLaTienda()).toContain("Agotado");
  });

  it("apagado, sale del listado (aunque estuviera en cache) y el resto queda", async () => {
    expect((await setConfig({ showOutOfStock: false })).status).toBe(200);

    const nombres = await nombresEnLaTienda();
    expect(nombres).not.toContain("Agotado");
    expect(nombres).toEqual(expect.arrayContaining(["Agua", "Combo sin stock propio"]));
  });

  it("apagado, sale también de los destacados", async () => {
    const res = await store("get", "/store/products?angle=NEW_ARRIVAL&limit=20");
    expect(res.status).toBe(200);

    const nombres = res.body.map((p) => p.name);
    expect(nombres).toContain("Agua");
    expect(nombres).not.toContain("Agotado");
  });

  it("el link directo y el panel lo siguen viendo", async () => {
    expect((await store("get", `/store/products/${productos.agotado.id}`)).status).toBe(200);

    const panel = await request(app).get("/products?limit=100").set("Cookie", adminCookie);
    expect(JSON.stringify(panel.body)).toContain("Agotado");
  });

  it("en modo carta el stock no cuenta", async () => {
    await prisma.tenantConfig.update({
      where: { tenantId: acme.id },
      data: { storeMode: "MENU" },
    });
    await setConfig({ showOutOfStock: false });

    expect(await nombresEnLaTienda()).toContain("Agotado");
  });
});
