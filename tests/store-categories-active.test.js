import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { seedTenants, cookieFor } from "./helpers.js";

// Desactivar una categoría en el panel es sacarla de la tienda: la tienda leía las
// mismas consultas que el panel y las mostraba igual. Una subcategoría activa de
// una categoría desactivada tampoco se ve: no tiene dónde colgarse.
let acme;
let adminCookie;
const ids = {};

async function crear(body) {
  const res = await request(app).post("/categories").set("Cookie", adminCookie).send(body);
  expect(res.status).toBe(201);
  return res.body.category?.id ?? res.body.id;
}

function store(path) {
  return request(app).get(path).set("X-Tenant-Slug", acme.slug);
}

function nombres(lista) {
  return lista.map((c) => c.name);
}

beforeAll(async () => {
  ({ acme } = await seedTenants());
  adminCookie = cookieFor(acme.users.find((u) => u.role === "ADMIN"));

  ids.visible = await crear({ name: "Visible" });
  ids.oculta = await crear({ name: "Oculta", isActive: false });
  ids.hijaDeOculta = await crear({ name: "Hija de oculta", parentId: ids.oculta });
  ids.hijaOculta = await crear({ name: "Hija oculta", parentId: ids.visible, isActive: false });
  ids.hijaVisible = await crear({ name: "Hija visible", parentId: ids.visible });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("la tienda solo ve categorías activas", () => {
  it("GET /store/categories deja afuera las inactivas y las que cuelgan de una inactiva", async () => {
    const res = await store("/store/categories");

    expect(res.status).toBe(200);
    expect(nombres(res.body)).toEqual(expect.arrayContaining(["Visible", "Hija visible"]));
    expect(nombres(res.body)).not.toContain("Oculta");
    expect(nombres(res.body)).not.toContain("Hija de oculta");
    expect(nombres(res.body)).not.toContain("Hija oculta");
  });

  it("con includeChildren, los hijos inactivos tampoco viajan", async () => {
    const res = await store("/store/categories?includeChildren=true");
    const visible = res.body.find((c) => c.name === "Visible");

    expect(nombres(visible.children)).toEqual(["Hija visible"]);
  });

  it("el árbol no tiene las ramas inactivas", async () => {
    const res = await store("/store/categories/tree");
    const todas = JSON.stringify(res.body);

    expect(todas).toContain("Hija visible");
    expect(todas).not.toContain("Oculta");
    expect(todas).not.toContain("Hija de oculta");
    expect(todas).not.toContain("Hija oculta");
  });

  it("GET /store/categories/:id de una inactiva, o de una que cuelga de una inactiva → 404", async () => {
    expect((await store(`/store/categories/${ids.oculta}`)).status).toBe(404);
    expect((await store(`/store/categories/${ids.hijaDeOculta}`)).status).toBe(404);
  });

  it("GET /store/categories/:id de una activa no trae sus hijos inactivos", async () => {
    const res = await store(`/store/categories/${ids.visible}`);

    expect(res.status).toBe(200);
    expect(nombres(res.body.children)).toEqual(["Hija visible"]);
  });

  it("el panel sigue viendo todas", async () => {
    const res = await request(app).get("/categories").set("Cookie", adminCookie);
    const lista = res.body.categories ?? res.body;

    expect(nombres(lista)).toEqual(
      expect.arrayContaining(["Visible", "Oculta", "Hija de oculta", "Hija oculta"])
    );
  });
});
