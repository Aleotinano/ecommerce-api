import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, seedTenantConfig, cookieFor } from "./helpers.js";

let acme;
let shopco;
let acmeAdmin;
let acmeCustomer;
let shopcoAdmin;

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  await seedTenantConfig(acme.id);
  await seedTenantConfig(shopco.id);

  acmeAdmin = acme.users.find((u) => u.role === "ADMIN");
  acmeCustomer = acme.users.find((u) => u.role === "CUSTOMER");
  shopcoAdmin = shopco.users.find((u) => u.role === "ADMIN");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("POST /couriers — alta de repartidor", () => {
  it("sin auth → 401", async () => {
    const res = await request(app)
      .post("/couriers")
      .send({ name: "Juan", phone: "2644123456" });
    expect(res.status).toBe(401);
  });

  it("CUSTOMER no puede crear → 401", async () => {
    const res = await request(app)
      .post("/couriers")
      .set("Cookie", cookieFor(acmeCustomer))
      .send({ name: "Juan", phone: "2644123456" });
    expect(res.status).toBe(401);
  });

  it("ADMIN crea un repartidor, el teléfono queda normalizado", async () => {
    const res = await request(app)
      .post("/couriers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ name: "Juan Reparto", phone: "264 412-3456" });

    expect(res.status).toBe(201);
    expect(res.body.courier.name).toBe("Juan Reparto");
    expect(res.body.courier.phone).toBe("5492644123456");
    expect(res.body.courier.isActive).toBe(true);
  });

  it("teléfono repetido en el mismo tenant → 409", async () => {
    await request(app)
      .post("/couriers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ name: "Repartidor A", phone: "2644111111" });

    const res = await request(app)
      .post("/couriers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ name: "Repartidor B", phone: "2644111111" });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("COURIER_PHONE_ALREADY_EXISTS");
  });

  it("mismo teléfono en OTRO tenant → 201 (no es un conflicto global)", async () => {
    await request(app)
      .post("/couriers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ name: "Compartido", phone: "2644222222" });

    const res = await request(app)
      .post("/couriers")
      .set("Cookie", cookieFor(shopcoAdmin))
      .send({ name: "Compartido en shopco", phone: "2644222222" });

    expect(res.status).toBe(201);
  });

  it("teléfono ilegible → 400", async () => {
    const res = await request(app)
      .post("/couriers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ name: "Sin teléfono", phone: "12" });

    expect(res.status).toBe(400);
  });
});

describe("GET /couriers y PATCH /couriers/:id", () => {
  it("PATCH isActive: false desactiva sin borrar", async () => {
    const created = await request(app)
      .post("/couriers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ name: "A desactivar", phone: "2644333333" });

    const res = await request(app)
      .patch(`/couriers/${created.body.courier.id}`)
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ isActive: false });

    expect(res.status).toBe(200);
    expect(res.body.courier.isActive).toBe(false);
  });

  it("GET /couriers?isActive=true excluye a los desactivados", async () => {
    const res = await request(app)
      .get("/couriers?isActive=true")
      .set("Cookie", cookieFor(acmeAdmin));

    expect(res.status).toBe(200);
    expect(res.body.every((c) => c.isActive)).toBe(true);
  });
});

describe("DELETE /couriers/:id", () => {
  it("sin órdenes despachadas → 200", async () => {
    const created = await request(app)
      .post("/couriers")
      .set("Cookie", cookieFor(acmeAdmin))
      .send({ name: "A borrar", phone: "2644444444" });

    const res = await request(app)
      .delete(`/couriers/${created.body.courier.id}`)
      .set("Cookie", cookieFor(acmeAdmin));

    expect(res.status).toBe(200);

    const getRes = await request(app)
      .get(`/couriers/${created.body.courier.id}`)
      .set("Cookie", cookieFor(acmeAdmin));
    expect(getRes.status).toBe(404);
  });

  it("repartidor inexistente → 404", async () => {
    const res = await request(app)
      .delete("/couriers/999999")
      .set("Cookie", cookieFor(acmeAdmin));
    expect(res.status).toBe(404);
  });
});
