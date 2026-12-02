import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, seedTenantConfig, bearerFor } from "./helpers.js";
import { ProductModel } from "../modules/catalog/products/products.service.js";
import { resolveServiceBooking } from "../shared/domain/service-booking.js";

let acme;
let customer;
let customerBearer;
let medialuna;
let masaje;

function store(method, path) {
  return request(app)[method](path)
    .set("X-Tenant-Slug", acme.slug)
    .set("Authorization", customerBearer);
}

const pedido = { fulfillmentMethod: "PICKUP", paymentMethod: "CASH" };

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id);
  customer = acme.users.find((u) => u.role === "CUSTOMER");
  customerBearer = bearerFor(customer);

  medialuna = await prisma.product.create({
    data: {
      tenantId: acme.id,
      name: "Medialuna",
      type: "PRODUCTO",
      variants: {
        create: [{ tenantId: acme.id, price: 1000, stock: 50, sku: "MEDIALUNA-GUARD", isDefault: true }],
      },
    },
  });
  masaje = await ProductModel.create({
    tenantId: acme.id,
    name: "Masaje",
    type: "SERVICIO",
    price: 15000,
  });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("doble confirmación", () => {
  it("dos «Confirmar» seguidos crean un solo pedido", async () => {
    await store("delete", "/store/cart");
    await store("post", `/store/cart/${medialuna.id}`).send({});
    const antes = await prisma.order.count({ where: { tenantId: acme.id, userId: customer.id } });

    const respuestas = await Promise.all([
      store("post", "/store/orders").send(pedido),
      store("post", "/store/orders").send(pedido),
    ]);

    const estados = respuestas.map((r) => r.status).sort();
    // El segundo encuentra el carrito ya consumido (409) o, si llegó después de que
    // el primero terminara, vacío (400 EMPTY_CART). Nunca un segundo pedido.
    expect(estados[0]).toBe(201);
    expect([400, 409]).toContain(estados[1]);
    const despues = await prisma.order.count({ where: { tenantId: acme.id, userId: customer.id } });
    expect(despues - antes).toBe(1);
  });
});

describe("turnos vencidos en el checkout de la tienda", () => {
  const ayer = () => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return d;
  };

  async function carritoConTurnoDeAyer() {
    await store("delete", "/store/cart");
    const cart = await prisma.cart.upsert({
      where: { userId: customer.id },
      update: {},
      create: { tenantId: acme.id, userId: customer.id },
    });
    await prisma.cartItem.create({
      data: {
        cartId: cart.id,
        productId: masaje.id,
        variantId: masaje.variants[0].id,
        quantity: 1,
        serviceDate: ayer(),
        serviceTime: "10:00",
      },
    });
  }

  it("un turno que venció mientras estaba en el carrito no se confirma", async () => {
    await carritoConTurnoDeAyer();

    const res = await store("post", "/store/orders").send(pedido);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("SERVICE_DATE_IN_PAST");
  });

  it("el carrito lo avisa antes de confirmar", async () => {
    await carritoConTurnoDeAyer();

    const res = await store("get", "/store/cart");

    expect(res.body.total).toBeNull();
    expect(res.body.checkoutError.code).toBe("SERVICE_DATE_IN_PAST");
  });
});

describe("un turno de hoy se compara también por hora", () => {
  const servicio = { id: 1, type: "SERVICIO", serviceRecipient: "DIRECTO" };
  const hoyALas = (hh, mm) => {
    const d = new Date();
    d.setHours(hh, mm, 0, 0);
    return d;
  };
  const fechaDe = (d) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

  it("hoy a las 10 pedido a las 18 → vencido", () => {
    const now = hoyALas(18, 0);

    expect(() =>
      resolveServiceBooking(servicio, { date: fechaDe(now), time: "10:00" }, { rejectPast: true, now })
    ).toThrow(expect.objectContaining({ code: "SERVICE_DATE_IN_PAST" }));
  });

  it("hoy a las 20 pedido a las 18 → vale", () => {
    const now = hoyALas(18, 0);

    expect(
      resolveServiceBooking(servicio, { date: fechaDe(now), time: "20:00" }, { rejectPast: true, now })
        .serviceTime
    ).toBe("20:00");
  });
});
