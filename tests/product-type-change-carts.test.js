/**
 * Cambio de tipo de producto con carritos vivos [R#45].
 *
 * Una línea de carrito guarda la forma del tipo con que se agregó (variante, turno o
 * selección de combo), y el checkout la revalida contra el tipo actual. Al cambiar el
 * tipo, las líneas afectadas se borran: las del propio producto y los combos que lo
 * llevan como componente.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import prisma from "../shared/infra/prisma.js";
import { ProductModel } from "../modules/catalog/products/products.service.js";
import { seedTenants } from "./helpers.js";

let acme;
let cart;

const FUTURE = new Date("2099-10-05");

async function createProduct(name, type = "PRODUCTO") {
  return ProductModel.create({
    tenantId: acme.id,
    name,
    type,
    variants: [{ attributes: {}, stock: type === "SERVICIO" ? 0 : 10, price: 1000 }],
  });
}

async function addLine(product, extra = {}) {
  return prisma.cartItem.create({
    data: {
      cartId: cart.id,
      productId: product.id,
      variantId: product.variants?.[0]?.id ?? null,
      quantity: 1,
      ...extra,
    },
  });
}

const lineExists = async (line) =>
  (await prisma.cartItem.findUnique({ where: { id: line.id } })) !== null;

beforeAll(async () => {
  ({ acme } = await seedTenants());
});

beforeEach(async () => {
  cart = await prisma.cart.create({ data: { tenantId: acme.id, guestId: crypto.randomUUID() } });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("Cambio de tipo con carritos vivos", () => {
  it("SERVICIO → PRODUCTO borra la línea con turno y deja las demás", async () => {
    const service = await createProduct("Corte de pelo", "SERVICIO");
    const other = await createProduct("Shampoo");
    const serviceLine = await addLine(service, { serviceDate: FUTURE, serviceTime: "10:00" });
    const otherLine = await addLine(other);

    await ProductModel.edit({ tenantId: acme.id, id: service.id }, { type: "PRODUCTO" });

    expect(await lineExists(serviceLine)).toBe(false);
    expect(await lineExists(otherLine)).toBe(true);
  });

  it("PRODUCTO → SERVICIO borra la línea sin turno", async () => {
    const product = await createProduct("Masaje mal cargado");
    const line = await addLine(product);

    await ProductModel.edit({ tenantId: acme.id, id: product.id }, { type: "SERVICIO" });

    expect(await lineExists(line)).toBe(false);
  });

  it("un componente que deja de ser PRODUCTO borra los combos que lo llevan", async () => {
    const brownie = await createProduct("Brownie");
    const cookie = await createProduct("Cookie");
    const combo = await ProductModel.create({
      tenantId: acme.id,
      name: "Caja dulce",
      type: "COMBO",
      price: 5000,
      comboMinItems: 1,
      comboMaxItems: 4,
      comboOptions: [{ allowedProductId: brownie.id }, { allowedProductId: cookie.id }],
    });

    const withBrownie = await addLine(combo, {
      variantId: null,
      comboSelection: [
        { productId: brownie.id, variantId: brownie.variants[0].id, quantity: 1 },
        { productId: cookie.id, variantId: cookie.variants[0].id, quantity: 1 },
      ],
    });
    const otherCart = await prisma.cart.create({
      data: { tenantId: acme.id, guestId: crypto.randomUUID() },
    });
    const onlyCookies = await prisma.cartItem.create({
      data: {
        cartId: otherCart.id,
        productId: combo.id,
        quantity: 1,
        comboSelection: [{ productId: cookie.id, variantId: cookie.variants[0].id, quantity: 2 }],
      },
    });

    await ProductModel.edit({ tenantId: acme.id, id: brownie.id }, { type: "SERVICIO" });

    expect(await lineExists(withBrownie)).toBe(false);
    expect(await lineExists(onlyCookies)).toBe(true);
  });

  it("una edición sin cambio de tipo no toca el carrito", async () => {
    const product = await createProduct("Taza");
    const line = await addLine(product);

    await ProductModel.edit({ tenantId: acme.id, id: product.id }, { name: "Taza grande" });
    await ProductModel.edit({ tenantId: acme.id, id: product.id }, { type: "PRODUCTO" });

    expect(await lineExists(line)).toBe(true);
  });
});
