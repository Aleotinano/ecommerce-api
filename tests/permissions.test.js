import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { hashPassword } from "../shared/utils/password.js";
import {
  PANEL_ROLES,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  permissionsOf,
} from "../modules/auth/lib/permissions.js";
import { seedTenants, seedTenantConfig, cookieFor } from "./helpers.js";

// Qué ve cada rol, contra los routers de verdad. La matriz de abajo está escrita a
// mano a propósito: si alguien cambia `ROLE_PERMISSIONS` o el permiso de un router,
// este test tiene que fallar y obligar a decidirlo en voz alta.

let acme;
const users = {};

async function crearUsuario(role, overrides = {}) {
  return prisma.user.create({
    data: {
      tenantId: acme.id,
      username: `${role.toLowerCase()}_perm`,
      email: `${role.toLowerCase()}@perm.acme.com`,
      password: await hashPassword("password123"),
      role,
      emailVerified: true,
      ...overrides,
    },
  });
}

beforeAll(async () => {
  ({ acme } = await seedTenants());
  await seedTenantConfig(acme.id, { cashRegisterEnabled: true });

  users.ADMIN = acme.users.find((u) => u.role === "ADMIN");
  users.CUSTOMER = acme.users.find((u) => u.role === "CUSTOMER");
  users.STAFF = await crearUsuario("STAFF");
  users.CASHIER = await crearUsuario("CASHIER");
  users.COURIER = await crearUsuario("COURIER");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("el mapa rol → permisos", () => {
  it("cubre todos los roles del enum de la base", () => {
    const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
    const roles = schema
      .match(/enum Role \{([^}]*)\}/)[1]
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual(roles.sort());
  });

  it("el Admin tiene todo menos «Mis envíos», que es del repartidor", () => {
    const todos = Object.values(PERMISSIONS);
    expect(permissionsOf("ADMIN").sort()).toEqual(
      todos.filter((p) => p !== PERMISSIONS.MIS_ENVIOS).sort(),
    );
  });

  it("el cliente del storefront no entra al panel", () => {
    expect(PANEL_ROLES).not.toContain("CUSTOMER");
    expect(permissionsOf("CUSTOMER")).toEqual([]);
  });
});

// Un endpoint por permiso. Lo que importa es si el guard deja PASAR: con acceso,
// el request sigue y termina en lo que sea (400 de validación, 404, 200); sin
// acceso, 403 antes de tocar nada.
const PROBES = {
  catalogo: () => ["post", "/categories", {}],
  ordenes: () => ["get", "/orders/all"],
  despacho: () => ["get", "/couriers/999999/route"],
  repartidores: () => ["post", "/couriers", {}],
  caja: () => ["get", "/cash-register/current"],
  "caja:configurar": () => ["post", "/cash-register/categories", {}],
  estadisticas: () => ["get", "/stats/dashboard"],
  configuracion: () => ["put", "/delivery/tiers", {}],
  equipo: () => ["patch", "/staff/999999", { role: "STAFF" }],
  "comprobantes:borrar": () => ["delete", "/orders/999999/receipts/1"],
  // El repartidor de la matriz no tiene ficha ligada: pasar el guard termina en
  // 409 COURIER_NOT_LINKED, que es justamente «pasó».
  "mis-envios": () => ["get", "/me/deliveries"],
};

const MATRIX = {
  ADMIN: ["catalogo", "ordenes", "despacho", "repartidores", "caja", "caja:configurar", "estadisticas", "configuracion", "equipo", "comprobantes:borrar"],
  STAFF: ["catalogo", "ordenes", "despacho", "repartidores", "caja", "estadisticas"],
  CASHIER: ["ordenes", "caja"],
  COURIER: ["mis-envios"],
  CUSTOMER: [],
};

function call(user, [method, path, body]) {
  const req = request(app)[method](path).set("Cookie", cookieFor(user));
  return body === undefined ? req : req.send(body);
}

describe("cada rol entra solo a lo suyo", () => {
  for (const [role, allowed] of Object.entries(MATRIX)) {
    describe(role, () => {
      for (const [permission, probe] of Object.entries(PROBES)) {
        const passes = allowed.includes(permission);

        const denied = role === "CUSTOMER" ? "401" : "403";

        it(`${permission} → ${passes ? "pasa" : denied}`, async () => {
          const res = await call(users[role], probe());

          if (passes) {
            expect(res.status).not.toBe(403);
            expect(res.status).not.toBe(401);
          } else if (role === "CUSTOMER") {
            // Un cliente no tiene sesión del panel: lo corta verifyToken, antes del permiso.
            expect(res.status).toBe(401);
          } else {
            expect(res.status).toBe(403);
            expect(res.body.error.code).toBe("FORBIDDEN");
          }
        });
      }
    });
  }

  it("un Cajero ve las órdenes pero no arma el despacho", async () => {
    const ordenes = await call(users.CASHIER, ["get", "/orders/all"]);
    const asignar = await call(users.CASHIER, ["post", "/orders/1/dispatch", { courierId: 1 }]);

    expect(ordenes.status).toBe(200);
    expect(asignar.status).toBe(403);
  });
});

describe("los permisos se leen de la base, no del token", () => {
  it("una cuenta desactivada deja de entrar en el momento, con el token vigente", async () => {
    const cajero = await crearUsuario("CASHIER", {
      username: "cajero_baja",
      email: "cajero.baja@perm.acme.com",
    });
    const cookie = cookieFor(cajero);

    expect((await request(app).get("/orders/all").set("Cookie", cookie)).status).toBe(200);

    await prisma.user.update({ where: { id: cajero.id }, data: { isActive: false } });

    const res = await request(app).get("/orders/all").set("Cookie", cookie);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("ACCOUNT_DISABLED");
  });

  it("un cambio de rol vale sin volver a loguearse", async () => {
    const persona = await crearUsuario("CASHIER", {
      username: "cajero_a_repartidor",
      email: "cambio.rol@perm.acme.com",
    });
    const cookie = cookieFor(persona);

    await prisma.user.update({ where: { id: persona.id }, data: { role: "COURIER" } });

    const res = await request(app).get("/orders/all").set("Cookie", cookie);
    expect(res.status).toBe(403);
    expect(res.body.error.details.role).toBe("COURIER");
  });
});

describe("login y /auth/me", () => {
  const login = (email) =>
    request(app).post("/auth/login").send({ email, password: "password123" });

  it.each(["CASHIER", "COURIER", "STAFF"])("un %s entra al panel", async (role) => {
    const res = await login(users[role].email);
    expect(res.status).toBe(200);
    expect(res.body.usuario.role).toBe(role);
  });

  it("el login ya trae el id y los permisos: el panel elige a dónde entrar sin esperar a /auth/me", async () => {
    const res = await login(users.COURIER.email);
    expect(res.body.usuario).toMatchObject({
      id: users.COURIER.id,
      email: users.COURIER.email,
      permissions: ["mis-envios"],
    });
  });

  it("una cuenta desactivada no entra (y solo lo dice con la contraseña correcta)", async () => {
    await crearUsuario("STAFF", {
      username: "encargado_baja",
      email: "encargado.baja@perm.acme.com",
      isActive: false,
    });

    const conClave = await login("encargado.baja@perm.acme.com");
    expect(conClave.status).toBe(403);
    expect(conClave.body.error.code).toBe("ACCOUNT_DISABLED");

    const sinClave = await request(app)
      .post("/auth/login")
      .send({ email: "encargado.baja@perm.acme.com", password: "otra-clave-1" });
    expect(sinClave.status).toBe(401);
    expect(sinClave.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("/auth/me manda los permisos del rol, leídos de la base", async () => {
    const res = await request(app).get("/auth/me").set("Cookie", cookieFor(users.CASHIER));

    expect(res.status).toBe(200);
    expect(res.body.usuario.role).toBe("CASHIER");
    expect(res.body.usuario.permissions.sort()).toEqual(["caja", "ordenes"]);
  });

  it("/auth/me del repartidor: solo «Mis envíos»", async () => {
    const res = await request(app).get("/auth/me").set("Cookie", cookieFor(users.COURIER));
    expect(res.body.usuario.permissions).toEqual(["mis-envios"]);
  });
});

// Tarea 14 del AUDIT: las lecturas del panel solo pedían login. Un repartidor leía el
// catálogo y las órdenes, y una cuenta desactivada seguía leyendo hasta que vencía
// su token.
describe("lecturas del panel", () => {
  const leer = (user, path) => request(app).get(path).set("Cookie", cookieFor(user));
  const LECTURAS = ["/products", "/categories", "/promos", "/orders"];

  it.each(LECTURAS)("el repartidor no lee %s", async (path) => {
    const res = await leer(users.COURIER, path);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("FORBIDDEN");
  });

  it.each(LECTURAS)("el cajero sí lee %s (lo usa el mostrador)", async (path) => {
    expect((await leer(users.CASHIER, path)).status).toBe(200);
  });

  it("una cuenta desactivada deja de leer en el momento, sin esperar al token", async () => {
    const baja = await crearUsuario("STAFF", {
      username: "lectura_baja",
      email: "lectura.baja@perm.acme.com",
      isActive: false,
    });

    for (const path of [...LECTURAS, `/tenant-config/${acme.id}`]) {
      const res = await leer(baja, path);
      expect(res.status, path).toBe(401);
      expect(res.body.error.code).toBe("ACCOUNT_DISABLED");
    }
  });

  it("la config de la tienda la lee cualquier cuenta activa del panel", async () => {
    expect((await leer(users.COURIER, `/tenant-config/${acme.id}`)).status).toBe(200);
  });
});
