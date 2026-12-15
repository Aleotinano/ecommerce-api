import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import request from "supertest";

// La demo pública tiene las credenciales del admin publicadas: tiene que poder
// mostrar todo el panel sin que un visitante pueda dejar afuera a los demás, cargar
// credenciales propias ni subir archivos a la cuenta de Cloudinary.
const { uploadMock, CREDS } = vi.hoisted(() => ({
  uploadMock: vi.fn(),
  CREDS: { cloud_name: "cuenta-test", api_key: "key", api_secret: "secret" },
}));
vi.mock("../shared/storage/credentials.js", () => ({
  default: { uploader: { upload: uploadMock, destroy: vi.fn() }, utils: {} },
  ENV_CREDENTIALS: CREDS,
  credentialsFor: vi.fn(async () => CREDS),
  credentialsForCloudName: vi.fn(async () => CREDS),
  isEnvAccount: () => true,
  platformAccountConfigured: () => true,
}));

const prisma = (await import("../shared/infra/prisma.js")).default;
const { app } = await import("../app.js");
const { seedTenants, seedTenantConfig, cookieFor } = await import("./helpers.js");
const { DEMO_DAILY_LIMIT_PER_IP } = await import("../modules/auth/demo.middleware.js");
const { getRedis } = await import("../shared/infra/redis.js");

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("x")]);

let acme;
let shopco;
let admin;
let cookie;
let product;

beforeAll(async () => {
  ({ acme, shopco } = await seedTenants());
  await seedTenantConfig(acme.id);
  await seedTenantConfig(shopco.id);
  await prisma.tenant.update({ where: { id: acme.id }, data: { isDemo: true } });

  admin = acme.users.find((u) => u.role === "ADMIN");
  cookie = cookieFor(admin);
  product = acme.categories[0].products[0];

  // El cupo vive en Redis por día: sin esto, una corrida anterior del mismo día
  // ya lo dejó gastado.
  const redis = getRedis();
  if (redis) {
    const keys = await redis.keys("demo:quota:*");
    if (keys.length) await redis.del(...keys);
  }
});

afterAll(async () => {
  await prisma.tenant.update({ where: { id: acme.id }, data: { isDemo: false } });
  await prisma.$disconnect();
});

const expectDemoReadOnly = (res) => {
  expect(res.status).toBe(403);
  expect(res.body.error.code).toBe("DEMO_READ_ONLY");
};

describe("modo demo", () => {
  it("/auth/me avisa que el tenant es la demo", async () => {
    const res = await request(app).get("/auth/me").set("Cookie", cookie);

    expect(res.status).toBe(200);
    expect(res.body.tenant.isDemo).toBe(true);
  });

  it("el equipo se ve pero no se toca: ni altas ni cambio de contraseña propia", async () => {
    expect((await request(app).get("/staff").set("Cookie", cookie)).status).toBe(200);

    expectDemoReadOnly(
      await request(app)
        .post("/staff")
        .set("Cookie", cookie)
        .send({ username: "intruso", email: "intruso@acme.com", password: "password123", role: "ADMIN" })
    );
    expectDemoReadOnly(
      await request(app)
        .post(`/staff/${admin.id}/password`)
        .set("Cookie", cookie)
        .send({ password: "otraClave123" })
    );
  });

  it("la configuración se lee pero no se cambia", async () => {
    expect((await request(app).get(`/tenant-config/${acme.id}`).set("Cookie", cookie)).status).toBe(200);

    expectDemoReadOnly(
      await request(app).patch(`/tenant-config/${acme.id}`).set("Cookie", cookie).send({ storeName: "Hackeado" })
    );
    const config = await prisma.tenantConfig.findUnique({ where: { tenantId: acme.id } });
    expect(config.storeName).not.toBe("Hackeado");
  });

  it("el catálogo se edita, pero sin subir fotos", async () => {
    const edit = await request(app)
      .patch(`/products/${product.id}`)
      .set("Cookie", cookie)
      .send({ isActive: true });
    expect(edit.status).toBe(200);

    uploadMock.mockClear();
    const conFoto = await request(app)
      .patch(`/products/${product.id}`)
      .set("Cookie", cookie)
      .field("isActive", "true")
      .attach("image", PNG, { filename: "foto.png", contentType: "image/png" });

    expectDemoReadOnly(conFoto);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("no se cambian nombres ni descripciones de lo que ya existe", async () => {
    expectDemoReadOnly(
      await request(app)
        .patch(`/products/${product.id}`)
        .set("Cookie", cookie)
        .send({ description: "spam" })
    );
    expectDemoReadOnly(
      await request(app)
        .patch(`/categories/${acme.categories[0].id}`)
        .set("Cookie", cookie)
        .send({ name: "spam" })
    );
  });

  it("las fotos no se cambian por link ni se quitan, ni dentro de las variantes", async () => {
    const img = "https://ejemplo.com/otra.png";
    const category = acme.categories[0];
    const send = (method, path, body) => request(app)[method](path).set("Cookie", cookie).send(body);

    expectDemoReadOnly(await send("patch", `/products/${product.id}`, { img: null }));
    expectDemoReadOnly(await send("patch", `/products/${product.id}`, { img }));
    expectDemoReadOnly(await send("patch", `/products/${product.id}`, { variants: [{ img }] }));
    expectDemoReadOnly(await send("post", "/products", { name: "Con link", img }));
    expectDemoReadOnly(await send("patch", `/categories/${category.id}`, { imageUrl: null }));
    expectDemoReadOnly(await send("patch", `/variants/${product.id}/1`, { img }));

    const quitar = await request(app)
      .patch(`/products/${product.id}`)
      .set("Cookie", cookie)
      .field("isActive", "true")
      .field("img", "null");
    expectDemoReadOnly(quitar);
  });

  it("no se elimina nada del catálogo: se desactiva", async () => {
    for (const path of [
      `/products/${product.id}`,
      `/categories/${acme.categories[0].id}`,
      `/variants/${product.id}/1`,
    ]) {
      expectDemoReadOnly(await request(app).delete(path).set("Cookie", cookie));
    }
    expect(await prisma.product.count({ where: { id: product.id } })).toBe(1);
  });

  it("las altas tienen un cupo diario; una que rebota por validación no lo gasta", async () => {
    const crear = (body) => request(app).post("/categories").set("Cookie", cookie).send(body);

    expect((await crear({})).status).toBe(400);

    for (let i = 1; i <= DEMO_DAILY_LIMIT_PER_IP; i++) {
      const res = await crear({ name: `Categoría demo ${i}` });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
    }

    const pasada = await crear({ name: "Una más" });
    expect(pasada.status).toBe(429);
    expect(pasada.body.error.code).toBe("DEMO_LIMIT_REACHED");
  });

  it("POST /auth/demo entra como el admin de la demo, sin contraseña", async () => {
    const res = await request(app).post("/auth/demo");

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.usuario.id).toBe(admin.id);
    expect(res.body.tenant).toEqual({ slug: acme.slug, isDemo: true });

    const sessionCookie = res.headers["set-cookie"].find((c) => c.startsWith("access_token="));
    const me = await request(app).get("/auth/me").set("Cookie", sessionCookie.split(";")[0]);
    expect(me.body.tenant.isDemo).toBe(true);
  });

  it("tampoco se suben comprobantes a las órdenes", async () => {
    uploadMock.mockClear();
    const res = await request(app)
      .post("/orders/1/receipts")
      .set("Cookie", cookie)
      .attach("receipt", PNG, { filename: "comprobante.png", contentType: "image/png" });

    expectDemoReadOnly(res);
    expect(uploadMock).not.toHaveBeenCalled();
  });

  it("un tenant normal no se entera", async () => {
    const shopcoCookie = cookieFor(shopco.users.find((u) => u.role === "ADMIN"));
    const res = await request(app)
      .patch(`/tenant-config/${shopco.id}`)
      .set("Cookie", shopcoCookie)
      .send({ storeName: "Shopco" });
    expect(res.status).toBe(200);

    const texto = await request(app)
      .patch(`/categories/${shopco.categories[0].id}`)
      .set("Cookie", shopcoCookie)
      .send({ name: "Renombrada" });
    expect(texto.status, JSON.stringify(texto.body)).toBe(200);
  });

  it("sin tenant demo, POST /auth/demo responde 404", async () => {
    await prisma.tenant.update({ where: { id: acme.id }, data: { isDemo: false } });
    try {
      const res = await request(app).post("/auth/demo");
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("DEMO_NOT_AVAILABLE");
    } finally {
      await prisma.tenant.update({ where: { id: acme.id }, data: { isDemo: true } });
    }
  });
});
