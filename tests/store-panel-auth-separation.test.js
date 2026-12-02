import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";

/**
 * El storefront y el panel tienen sesiones distintas: el panel usa la cookie
 * httpOnly `access_token`, el storefront un Bearer que el front guarda
 * (front-md-guia/FRONTEND_INTEGRATION.md: "El storefront NO usa cookies"). Estos
 * casos fijan que una sesión no se filtre a la otra.
 */

const prisma = (await import("../shared/infra/prisma.js")).default;
const { app } = await import("../app.js");
const { seedTenants, loginAs, storeLoginAs, bearerFor } = await import("./helpers.js");

let acme;
let acmeAdmin;
let acmeCustomer;
let adminCookie;

beforeAll(async () => {
  ({ acme } = await seedTenants());
  acmeAdmin = acme.users.find((u) => u.role === "ADMIN");
  acmeCustomer = acme.users.find((u) => u.role === "CUSTOMER");
  ({ cookie: adminCookie } = await loginAs(app, { email: acmeAdmin.email }));
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("la cookie del panel no abre el storefront", () => {
  it("GET /store/auth/me solo con la cookie del panel → 401", async () => {
    const res = await request(app)
      .get("/store/auth/me")
      .set("X-Tenant-Slug", acme.slug)
      .set("Cookie", adminCookie);

    expect(res.status).toBe(401);
  });

  it("el Bearer de un cliente sigue funcionando", async () => {
    const res = await request(app)
      .get("/store/auth/me")
      .set("X-Tenant-Slug", acme.slug)
      .set("Authorization", bearerFor(acmeCustomer));

    expect(res.status).toBe(200);
    expect(res.body.usuario.id).toBe(acmeCustomer.id);
  });
});

describe("login del storefront", () => {
  it("una cuenta del panel no puede loguearse en la tienda", async () => {
    const { res } = await storeLoginAs(app, {
      slug: acme.slug,
      email: acmeAdmin.email,
    });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("INVALID_CREDENTIALS");
    expect(res.body.token).toBeUndefined();
  });

  it("un cliente sí", async () => {
    const { res, token } = await storeLoginAs(app, {
      slug: acme.slug,
      email: acmeCustomer.email,
    });

    expect(res.status).toBe(200);
    expect(token).toBeTruthy();
  });

  it("el logout de la tienda no borra la cookie del panel", async () => {
    const res = await request(app)
      .post("/store/auth/logout")
      .set("X-Tenant-Slug", acme.slug)
      .set("Cookie", adminCookie);

    expect(res.status).toBe(200);
    const setCookie = res.headers["set-cookie"] ?? [];
    expect(setCookie.some((c) => c.startsWith("access_token="))).toBe(false);
  });
});

describe("GET /store/orders/:id siempre es la vista del cliente", () => {
  it("un token de tienda con rol de staff no ve órdenes ajenas", async () => {
    const ajena = await prisma.order.create({
      data: {
        tenantId: acme.id,
        userId: null,
        total: 1000,
        origin: "STORE",
        contactName: "Otro cliente",
        contactPhone: "5491100000000",
      },
    });

    // Un token así ya no se emite (ver arriba), pero los emitidos antes del fix
    // duran 8 h: la vista no puede depender del rol que diga el token.
    const res = await request(app)
      .get(`/store/orders/${ajena.id}`)
      .set("X-Tenant-Slug", acme.slug)
      .set("Authorization", bearerFor(acmeAdmin));

    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain("5491100000000");
  });
});

describe("reenvío de verificación del panel", () => {
  it("no le reenvía a un cliente de la tienda con el mismo email", async () => {
    const cliente = await prisma.user.create({
      data: {
        tenantId: acme.id,
        username: "cliente-sin-verificar",
        email: "compartido@test.com",
        password: "x",
        role: "CUSTOMER",
        emailVerified: false,
      },
    });

    const res = await request(app)
      .post("/auth/resend-verification")
      .send({ email: "compartido@test.com" });

    expect(res.status).toBe(200);
    const fila = await prisma.user.findUnique({ where: { id: cliente.id } });
    expect(fila.emailVerificationTokenHash).toBeNull();
  });
});

describe("el token de la tienda no abre el panel", () => {
  // Panel y tienda firman con la misma clave y el mismo formato: un cliente que se
  // registró en la tienda podía mandar su token como cookie del panel.
  async function clienteComoCookieDelPanel() {
    const { token } = await storeLoginAs(app, {
      slug: acme.slug,
      email: acmeCustomer.email,
    });
    return `access_token=${token}`;
  }

  it.each([
    `/tenant-config/:tenantId`,
    "/products",
    "/orders",
    "/auth/me",
  ])("GET %s con el token de un cliente → 401", async (ruta) => {
    const cookie = await clienteComoCookieDelPanel();

    const res = await request(app)
      .get(ruta.replace(":tenantId", String(acme.id)))
      .set("Cookie", cookie);

    expect(res.status).toBe(401);
  });
});
