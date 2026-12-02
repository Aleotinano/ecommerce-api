import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import prisma from "../shared/infra/prisma.js";
import { app } from "../app.js";
import { hashPassword } from "../shared/utils/password.js";
import { StaffModel } from "../modules/staff/staff.service.js";
import { seedTenants, seedTenantConfig, cookieFor } from "./helpers.js";

// «Personal»: el equipo que da de alta el admin, y la cuenta con la que un
// repartidor entra a «Mis envíos».

let acme;
let shopco;
let admin;
let adminCookie;
let encargado;

async function crearUsuario(role, username, overrides = {}) {
  return prisma.user.create({
    data: {
      tenantId: acme.id,
      username,
      email: `${username}@staff.acme.com`,
      password: await hashPassword("password123"),
      role,
      emailVerified: true,
      ...overrides,
    },
  });
}

const login = (email, password = "password123") =>
  request(app).post("/auth/login").send({ email, password });

const api = (cookie, method, url, body) => {
  const req = request(app)[method](url).set("Cookie", cookie);
  return body === undefined ? req : req.send(body);
};

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  await seedTenantConfig(acme.id);

  admin = acme.users.find((u) => u.role === "ADMIN");
  adminCookie = cookieFor(admin);
  encargado = await crearUsuario("STAFF", "encargado");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("GET /staff — el equipo", () => {
  it("lista las cuentas del equipo del tenant, sin clientes ni repartidores", async () => {
    await crearUsuario("COURIER", "repartidor_lista");

    const res = await api(adminCookie, "get", "/staff");

    expect(res.status).toBe(200);
    const roles = new Set(res.body.staff.map((member) => member.role));
    expect([...roles].every((role) => ["ADMIN", "STAFF", "CASHIER"].includes(role))).toBe(true);
    expect(res.body.staff.some((member) => member.email === "admin@shopco.com")).toBe(false);
    expect(res.body.staff[0]).not.toHaveProperty("password");
  });

  it("el Encargado no gestiona el equipo", async () => {
    const res = await api(cookieFor(encargado), "get", "/staff");
    expect(res.status).toBe(403);
  });
});

describe("POST /staff — alta", () => {
  it("crea la cuenta ya verificada y con esa contraseña se entra", async () => {
    const res = await api(adminCookie, "post", "/staff", {
      username: "cajera_ana",
      email: "ana@staff.acme.com",
      password: "clave-ana",
      role: "CASHIER",
    });

    expect(res.status).toBe(201);
    expect(res.body.member).toMatchObject({ role: "CASHIER", isActive: true });

    const entrada = await login("ana@staff.acme.com", "clave-ana");
    expect(entrada.status).toBe(200);
    expect(entrada.body.usuario.role).toBe("CASHIER");
  });

  it("un repartidor no se da de alta acá: va desde su ficha", async () => {
    const res = await api(adminCookie, "post", "/staff", {
      username: "rep_equivocado",
      email: "rep@staff.acme.com",
      password: "password123",
      role: "COURIER",
    });
    expect(res.status).toBe(400);
  });

  it("un email que ya usa una cuenta del panel de OTRO tenant → 409: el login sería ambiguo", async () => {
    const res = await api(adminCookie, "post", "/staff", {
      username: "copia_shopco",
      email: "admin@shopco.com",
      password: "password123",
      role: "STAFF",
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("EMAIL_TAKEN");
  });

  it("un nombre de usuario repetido en el tenant → 409", async () => {
    const res = await api(adminCookie, "post", "/staff", {
      username: "encargado",
      email: "otro.encargado@staff.acme.com",
      password: "password123",
      role: "STAFF",
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("USERNAME_TAKEN");
  });
});

describe("PATCH /staff/:id — rol y baja", () => {
  it("cambia el rol", async () => {
    const persona = await crearUsuario("CASHIER", "cajero_asciende");

    const res = await api(adminCookie, "patch", `/staff/${persona.id}`, { role: "STAFF" });

    expect(res.status).toBe(200);
    expect(res.body.member.role).toBe("STAFF");
  });

  it("desactivada, la persona deja de entrar", async () => {
    const persona = await crearUsuario("CASHIER", "cajero_baja");

    await api(adminCookie, "patch", `/staff/${persona.id}`, { isActive: false });

    const entrada = await login(persona.email);
    expect(entrada.status).toBe(403);
    expect(entrada.body.error.code).toBe("ACCOUNT_DISABLED");
  });

  it("nadie se cambia el rol ni se desactiva a sí mismo", async () => {
    const res = await api(adminCookie, "patch", `/staff/${admin.id}`, { role: "CASHIER" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("CANNOT_CHANGE_SELF");
  });

  it("con dos Admin activos, uno le puede bajar el rol al otro", async () => {
    const otroAdmin = await crearUsuario("ADMIN", "admin_dos");

    const res = await api(adminCookie, "patch", `/staff/${otroAdmin.id}`, { role: "STAFF" });

    expect(res.status).toBe(200);
    expect(res.body.member.role).toBe("STAFF");
  });

  it("el servicio no deja al tenant sin un Admin activo", async () => {
    // Por HTTP no se llega: quien gestiona el equipo es un Admin activo y no se
    // puede tocar a sí mismo, así que siempre queda él. La guarda es la red para
    // el día que otro rol tenga Equipo, o para un script sin actor.
    const admins = await prisma.user.count({
      where: { tenantId: acme.id, role: "ADMIN", isActive: true },
    });
    expect(admins).toBe(1);

    await expect(
      StaffModel.update({ tenantId: acme.id, id: admin.id, role: "STAFF", actorId: null }),
    ).rejects.toMatchObject({ code: "LAST_ADMIN", statusCode: 409 });
    await expect(
      StaffModel.update({ tenantId: acme.id, id: admin.id, isActive: false, actorId: null }),
    ).rejects.toMatchObject({ code: "LAST_ADMIN" });
  });

  it("una cuenta de repartidor no se toca desde Equipo", async () => {
    const repartidor = await crearUsuario("COURIER", "rep_equipo");

    const res = await api(adminCookie, "patch", `/staff/${repartidor.id}`, { role: "STAFF" });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("COURIER_ACCOUNT");
  });

  it("una cuenta de otro tenant no existe", async () => {
    const ajeno = shopco.users.find((u) => u.role === "ADMIN");
    const res = await api(adminCookie, "patch", `/staff/${ajeno.id}`, { role: "STAFF" });
    expect(res.status).toBe(404);
  });
});

describe("POST /staff/:id/password", () => {
  it("la contraseña nueva es la que sirve para entrar", async () => {
    const persona = await crearUsuario("CASHIER", "cajero_clave");

    const res = await api(adminCookie, "post", `/staff/${persona.id}/password`, {
      password: "clave-nueva",
    });

    expect(res.status).toBe(200);
    expect((await login(persona.email, "clave-nueva")).status).toBe(200);
    expect((await login(persona.email, "password123")).status).toBe(401);
  });
});

describe("la cuenta de un repartidor", () => {
  const nuevoRepartidor = (name, phone) =>
    prisma.courier.create({ data: { tenantId: acme.id, name, phone } });

  it("«Darle acceso»: entra a Mis envíos y nada más", async () => {
    const pau = await nuevoRepartidor("Pau Gómez", "5492644700001");

    const res = await api(adminCookie, "post", `/couriers/${pau.id}/access`, {
      email: "pau@reparto.acme.com",
      password: "clave-pau",
    });

    expect(res.status).toBe(201);
    expect(res.body.courier.access).toEqual({ email: "pau@reparto.acme.com", isActive: true });

    const user = await prisma.user.findFirst({ where: { email: "pau@reparto.acme.com" } });
    expect(user).toMatchObject({ role: "COURIER", username: "pau_gomez", tenantId: acme.id });

    const entrada = await login("pau@reparto.acme.com", "clave-pau");
    expect(entrada.status).toBe(200);
    const me = await request(app)
      .get("/auth/me")
      .set("Cookie", entrada.headers["set-cookie"]);
    expect(me.body.usuario.permissions).toEqual(["mis-envios"]);
  });

  it("el Encargado también le da acceso; el Cajero no", async () => {
    const lucas = await nuevoRepartidor("Lucas", "5492644700002");
    const cajero = await crearUsuario("CASHIER", "cajero_acceso");

    const sinPermiso = await api(cookieFor(cajero), "post", `/couriers/${lucas.id}/access`, {
      email: "lucas@reparto.acme.com",
      password: "password123",
    });
    expect(sinPermiso.status).toBe(403);

    const res = await api(cookieFor(encargado), "post", `/couriers/${lucas.id}/access`, {
      email: "lucas@reparto.acme.com",
      password: "password123",
    });
    expect(res.status).toBe(201);
  });

  it("dos veces → 409, y un repartidor inactivo no recibe cuenta", async () => {
    const cris = await nuevoRepartidor("Cris", "5492644700003");
    await api(adminCookie, "post", `/couriers/${cris.id}/access`, {
      email: "cris@reparto.acme.com",
      password: "password123",
    });

    const otraVez = await api(adminCookie, "post", `/couriers/${cris.id}/access`, {
      email: "cris2@reparto.acme.com",
      password: "password123",
    });
    expect(otraVez.body.error.code).toBe("COURIER_HAS_ACCESS");

    const inactivo = await prisma.courier.create({
      data: { tenantId: acme.id, name: "Nestor", phone: "5492644700004", isActive: false },
    });
    const res = await api(adminCookie, "post", `/couriers/${inactivo.id}/access`, {
      email: "nestor@reparto.acme.com",
      password: "password123",
    });
    expect(res.body.error.code).toBe("COURIER_INACTIVE");
  });

  it("apagar el acceso no toca la ficha; dar de baja al repartidor apaga el acceso", async () => {
    const delfi = await nuevoRepartidor("Delfi", "5492644700005");
    await api(adminCookie, "post", `/couriers/${delfi.id}/access`, {
      email: "delfi@reparto.acme.com",
      password: "password123",
    });

    const apagado = await api(adminCookie, "patch", `/couriers/${delfi.id}/access`, {
      isActive: false,
    });
    expect(apagado.body.courier).toMatchObject({ isActive: true, access: { isActive: false } });
    expect((await login("delfi@reparto.acme.com")).status).toBe(403);

    await api(adminCookie, "patch", `/couriers/${delfi.id}/access`, { isActive: true });
    expect((await login("delfi@reparto.acme.com")).status).toBe(200);

    await api(adminCookie, "patch", `/couriers/${delfi.id}`, { isActive: false });
    expect((await login("delfi@reparto.acme.com")).status).toBe(403);
  });

  it("borrar un repartidor con cuenta la deja apagada", async () => {
    const tomas = await nuevoRepartidor("Tomás", "5492644700006");
    await api(adminCookie, "post", `/couriers/${tomas.id}/access`, {
      email: "tomas@reparto.acme.com",
      password: "password123",
    });

    const res = await api(adminCookie, "delete", `/couriers/${tomas.id}`);

    expect(res.status).toBe(200);
    expect((await login("tomas@reparto.acme.com")).status).toBe(403);
  });

  it("la contraseña nueva del repartidor es la que sirve", async () => {
    const vale = await nuevoRepartidor("Vale", "5492644700007");
    await api(adminCookie, "post", `/couriers/${vale.id}/access`, {
      email: "vale@reparto.acme.com",
      password: "password123",
    });

    await api(adminCookie, "post", `/couriers/${vale.id}/access/password`, {
      password: "otra-clave",
    });

    expect((await login("vale@reparto.acme.com", "otra-clave")).status).toBe(200);
  });
});
