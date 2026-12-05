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
      .send({ description: "Editado desde la demo" });
    expect(edit.status).toBe(200);

    uploadMock.mockClear();
    const conFoto = await request(app)
      .patch(`/products/${product.id}`)
      .set("Cookie", cookie)
      .field("description", "Con foto")
      .attach("image", PNG, { filename: "foto.png", contentType: "image/png" });

    expectDemoReadOnly(conFoto);
    expect(uploadMock).not.toHaveBeenCalled();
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
    const res = await request(app)
      .patch(`/tenant-config/${shopco.id}`)
      .set("Cookie", cookieFor(shopco.users.find((u) => u.role === "ADMIN")))
      .send({ storeName: "Shopco" });

    expect(res.status).toBe(200);
  });
});
