import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomBytes } from "node:crypto";
import request from "supertest";
import prisma from "../lib/prisma.js";
import { app } from "../app.js";
import { decryptSecret } from "../lib/crypto.js";
import { seedTenants, seedTenantConfig, cookieFor } from "./helpers.js";

let acme;
let shopco;
let acmeAdminCookie;
let shopcoAdminCookie;

beforeAll(async () => {
  // El access token de WhatsApp se cifra en reposo (lib/crypto lee la clave de
  // env en runtime). La seteamos para los tests de token de abajo.
  process.env.WHATSAPP_TOKEN_ENC_KEY ||= randomBytes(32).toString("hex");

  const tenants = await seedTenants();
  acme = tenants.acme;
  shopco = tenants.shopco;

  await seedTenantConfig(acme.id);

  acmeAdminCookie = cookieFor(acme.users[0]);
  shopcoAdminCookie = cookieFor(shopco.users[0]);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("GET /tenant-config/:tenantId", () => {
  it("devuelve la configuración existente del tenant", async () => {
    const res = await request(app).get(`/tenant-config/${acme.id}`).set("Cookie", acmeAdminCookie);

    expect(res.status).toBe(200);
    expect(res.body.storeName).toBe("Acme Store");
    expect(res.body.currency).toBe("ARS");
    expect(res.body.locale).toBe("es-AR");
    expect(res.body.allowCartGuest).toBe(true);
  });

  it("incluye el flujo de venta, que el tenant lee pero no escribe", async () => {
    // El storefront necesita `paymentMethodsEnabled` para pintar solo los métodos
    // que el tenant acepta, aunque no pueda cambiarlos desde el panel.
    const res = await request(app).get(`/tenant-config/${acme.id}`).set("Cookie", acmeAdminCookie);

    expect(res.body.paymentMethodsEnabled).toEqual(["CASH", "TRANSFER", "MIXED"]);
    expect(res.body.fulfillmentMethodsEnabled).toEqual(["DELIVERY", "PICKUP"]);
    expect(res.body.depositEnabled).toBe(false);
    expect(res.body.depositPercentage).toBe(50);
    // Sin esto el storefront no sabe si montar el carrito.
    expect(res.body.storeMode).toBe("SHOP");
  });

  it("tenant sin configuración → 404 TENANT_CONFIG_NOT_FOUND", async () => {
    const res = await request(app).get(`/tenant-config/${shopco.id}`).set("Cookie", shopcoAdminCookie);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("TENANT_CONFIG_NOT_FOUND");
  });

  it("tenantId inválido → 400", async () => {
    const res = await request(app).get(`/tenant-config/abc`).set("Cookie", acmeAdminCookie);
    expect(res.status).toBe(400);
  });
});

// La config completa es del panel: trae datos operativos (caja, SLA, cuentas
// conectadas) que no tienen por qué salir a la calle. La tienda tiene su propia
// lectura, `GET /store/config`, con solo lo que pinta.
describe("quién lee qué de la config", () => {
  const INTERNOS = [
    "mercadoPagoUserId",
    "whatsappPhoneNumberId",
    "cloudinaryCloudName",
    "cashShiftStarts",
    "cashRegisterEnabled",
    "orderSlaTargets",
    "deliveryOriginLat",
    "deliveryOriginLng",
  ];

  it("la config completa pide login", async () => {
    const res = await request(app).get(`/tenant-config/${acme.id}`);

    expect(res.status).toBe(401);
  });

  it("un admin no lee la config completa de otra tienda", async () => {
    const res = await request(app)
      .get(`/tenant-config/${acme.id}`)
      .set("Cookie", shopcoAdminCookie);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("TENANT_MISMATCH");
  });

  it("la tienda pública recibe lo que pinta y nada operativo", async () => {
    const res = await request(app)
      .get("/store/config")
      .set("X-Tenant-Slug", acme.slug);

    expect(res.status).toBe(200);
    expect(res.body.storeName).toBe("Acme Store");
    expect(res.body.storeMode).toBe("SHOP");
    expect(res.body.paymentMethodsEnabled).toEqual(["CASH", "TRANSFER", "MIXED"]);
    // El tema que guarda el admin pisa al de la page-spec en la tienda: si no
    // viaja acá, el editor de tema del panel deja de tener efecto.
    expect(res.body).toHaveProperty("themeAccent");
    expect(res.body).toHaveProperty("themeDensity");
    for (const campo of INTERNOS) {
      expect(res.body).not.toHaveProperty(campo);
    }
  });
});

describe("PATCH /tenant-config/:tenantId", () => {
  it("sin sesión → 401", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .send({ storeName: "Nuevo nombre" });

    expect(res.status).toBe(401);
  });

  it("ADMIN puede actualizar campos válidos", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({
        storeName: "Acme Renovado",
        contactEmail: "nuevo@acme.com",
        currency: "usd",
      });

    expect(res.status).toBe(200);
    expect(res.body.config.storeName).toBe("Acme Renovado");
    expect(res.body.config.contactEmail).toBe("nuevo@acme.com");
    expect(res.body.config.currency).toBe("USD");
  });

  it("rechaza los campos de flujo de venta: no los configura el tenant", async () => {
    // El ADMIN de este PATCH es el admin DEL TENANT, así que el rol no alcanza
    // para distinguirlo de nosotros: el bloqueo es que el campo no está en
    // `updateTenantConfigObject`.
    const value = { depositPercentage: 30, storeMode: "MENU" };

    for (const field of [
      "storeMode",
      "paymentMethodsEnabled",
      "fulfillmentMethodsEnabled",
      "depositEnabled",
      "depositPercentage",
    ]) {
      const res = await request(app)
        .patch(`/tenant-config/${acme.id}`)
        .set("Cookie", acmeAdminCookie)
        .send({ [field]: value[field] ?? true });

      expect(res.status, field).toBe(400);
      expect(res.body.errors[field], field).toBeDefined();
    }
  });

  it("un campo de flujo NO se cuela junto a uno válido", async () => {
    // El caso peligroso: sin el rechazo explícito, Zod descartaba la clave y el
    // PATCH devolvía 200 habiendo guardado solo el nombre — la seña se perdía en
    // silencio.
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ storeName: "Con seña colada", depositEnabled: true });

    expect(res.status).toBe(400);

    const config = await prisma.tenantConfig.findUnique({
      where: { tenantId: acme.id },
      select: { storeName: true, depositEnabled: true },
    });
    expect(config.depositEnabled).toBe(false);
    expect(config.storeName).not.toBe("Con seña colada");
  });

  it("un PATCH que reenvía el payload del GET sigue funcionando", async () => {
    // `.strict()` habría roto esto, y es lo que hace un panel que hace PATCH del
    // objeto completo que leyó: `id` y `logoUrl` no son actualizables.
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ id: 999, logoUrl: "https://x/y.png", storeName: "Acme con echo" });

    expect(res.status).toBe(200);
    expect(res.body.config.storeName).toBe("Acme con echo");
  });

  it("crea config (upsert) si el tenant no tenía", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${shopco.id}`)
      .set("Cookie", shopcoAdminCookie)
      .send({ storeName: "ShopCo Store" });

    expect(res.status).toBe(200);
    expect(res.body.config.storeName).toBe("ShopCo Store");
  });

  it("body vacío → 400 (no hay cambios)", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({});

    expect(res.status).toBe(400);
  });

  it("email inválido → 400", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ contactEmail: "no-es-un-email" });

    expect(res.status).toBe(400);
  });

  it("locale con formato inválido → 400", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ locale: "espanol" });

    expect(res.status).toBe(400);
  });

  it("currency con largo distinto a 3 → 400", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ currency: "PESOS" });

    expect(res.status).toBe(400);
  });
});

describe("PATCH /tenant-config/:tenantId - orderSlaTargets", () => {
  it("guarda un mapa PARCIAL y lo devuelve en el GET", async () => {
    // Que sea parcial es el punto: el semáforo se prende donde el tenant lo pidió,
    // no en todo el tablero. Un record con clave enum en Zod 4 habría exigido los
    // cinco estados y este PATCH fallaría pidiendo READY, COMPLETED y CANCELLED.
    const targets = {
      NEW: { warn: 5, late: 10 },
      PROCESSING: { warn: 20, late: 35 },
    };

    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ orderSlaTargets: targets });

    expect(res.status).toBe(200);
    expect(res.body.config.orderSlaTargets).toEqual(targets);

    // Y vuelve por el GET, que es de donde lo lee el panel. Sirve además como
    // prueba de que la cache `t<id>:config` se invalidó al escribir: sin eso el
    // valor viejo se serviría por hasta 10 minutos.
    const get = await request(app).get(`/tenant-config/${acme.id}`).set("Cookie", acmeAdminCookie);
    expect(get.body.orderSlaTargets).toEqual(targets);
  });

  it("warn >= late → 400", async () => {
    for (const target of [{ warn: 40, late: 35 }, { warn: 20, late: 20 }]) {
      const res = await request(app)
        .patch(`/tenant-config/${acme.id}`)
        .set("Cookie", acmeAdminCookie)
        .send({ orderSlaTargets: { PROCESSING: target } });

      expect(res.status, JSON.stringify(target)).toBe(400);
    }
  });

  it("minutos no enteros o <= 0 → 400", async () => {
    for (const target of [{ warn: 0, late: 10 }, { warn: 2.5, late: 10 }]) {
      const res = await request(app)
        .patch(`/tenant-config/${acme.id}`)
        .set("Cookie", acmeAdminCookie)
        .send({ orderSlaTargets: { NEW: target } });

      expect(res.status, JSON.stringify(target)).toBe(400);
    }
  });

  it("código de estado inexistente → 400", async () => {
    // Sin esto se guardaba y no pintaba nunca nada, y el que lo cargó no tenía
    // forma de enterarse de que se equivocó.
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ orderSlaTargets: { EN_PREPARACION: { warn: 5, late: 10 } } });

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.errors)).toContain("EN_PREPARACION");
  });

  it("clave desconocida dentro del umbral → 400", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ orderSlaTargets: { NEW: { warn: 5, late: 10, critical: 20 } } });

    expect(res.status).toBe(400);
  });

  it("`{}` se acepta: es 'sin semáforo', no un error", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ orderSlaTargets: {} });

    expect(res.status).toBe(200);
    expect(res.body.config.orderSlaTargets).toEqual({});
  });

  it("null limpia los umbrales y devuelve 200, no 500", async () => {
    // El caso que rompió a `themeSections`: en un campo Json? de Prisma, `null` es
    // el VALOR JSON null ('null'::jsonb), que no es un objeto y viola el CHECK de
    // la migración. `JSON_NULLABLE_FIELDS` en services/tenant-config.js lo traduce
    // a `Prisma.DbNull`, que vacía la columna de verdad.
    await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ orderSlaTargets: { READY: { warn: 10, late: 20 } } });

    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ orderSlaTargets: null });

    expect(res.status).toBe(200);
    expect(res.body.config.orderSlaTargets).toBeNull();

    const stored = await prisma.tenantConfig.findUnique({
      where: { tenantId: acme.id },
      select: { orderSlaTargets: true },
    });
    expect(stored.orderSlaTargets).toBeNull();
  });
});

describe("PATCH /tenant-config/:tenantId - cashShiftStarts", () => {
  const horario = { morning: "07:00", afternoon: "12:30", night: "19:00" };

  it("guarda el horario de los turnos y lo devuelve en el GET", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ cashShiftStarts: horario });

    expect(res.status).toBe(200);
    expect(res.body.config.cashShiftStarts).toEqual(horario);

    const get = await request(app).get(`/tenant-config/${acme.id}`).set("Cookie", acmeAdminCookie);
    expect(get.body.cashShiftStarts).toEqual(horario);
  });

  it("una hora que no es HH:MM de 24 h → 400", async () => {
    for (const night of ["25:00", "19:70", "7:00", "tarde"]) {
      const res = await request(app)
        .patch(`/tenant-config/${acme.id}`)
        .set("Cookie", acmeAdminCookie)
        .send({ cashShiftStarts: { ...horario, night } });

      expect(res.status, night).toBe(400);
    }
  });

  it("dos turnos que arrancan a la misma hora → 400", async () => {
    // En cuál de los dos estamos a esa hora sería ambiguo, y el turno termina en
    // reportes: se rechaza acá en vez de resolverlo con una regla arbitraria.
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ cashShiftStarts: { morning: "08:00", afternoon: "08:00", night: "20:00" } });

    expect(res.status).toBe(400);
  });

  it("faltar un turno → 400: los tres o ninguno", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ cashShiftStarts: { morning: "08:00", afternoon: "14:00" } });

    expect(res.status).toBe(400);
  });

  it("null limpia el horario y vuelve a los defaults del código", async () => {
    // Mismo caso que `orderSlaTargets`: sin `JSON_NULLABLE_FIELDS` esto guardaría
    // el valor JSON null en vez de vaciar la columna.
    await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ cashShiftStarts: horario });

    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ cashShiftStarts: null });

    expect(res.status).toBe(200);
    expect(res.body.config.cashShiftStarts).toBeNull();

    const stored = await prisma.tenantConfig.findUnique({
      where: { tenantId: acme.id },
      select: { cashShiftStarts: true },
    });
    expect(stored.cashShiftStarts).toBeNull();
  });
});

describe("PATCH /tenant-config/:tenantId - whatsappAccessToken", () => {
  it("guarda el token cifrado y NO lo devuelve en la respuesta", async () => {
    const plainToken = "EAAG_token_de_la_marca_123";

    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ whatsappAccessToken: plainToken });

    expect(res.status).toBe(200);
    // Nunca se expone por la API.
    expect(res.body.config.whatsappAccessToken).toBeUndefined();

    // En la DB esta cifrado (no es el texto plano) y se puede descifrar de vuelta.
    const row = await prisma.tenantConfig.findUnique({
      where: { tenantId: acme.id },
      select: { whatsappAccessToken: true },
    });
    expect(row.whatsappAccessToken).not.toBe(plainToken);
    expect(decryptSecret(row.whatsappAccessToken)).toBe(plainToken);
  });

  it("null desconecta el token (lo guarda null)", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ whatsappAccessToken: null });

    expect(res.status).toBe(200);

    const row = await prisma.tenantConfig.findUnique({
      where: { tenantId: acme.id },
      select: { whatsappAccessToken: true },
    });
    expect(row.whatsappAccessToken).toBeNull();
  });

  it("token vacío → 400", async () => {
    const res = await request(app)
      .patch(`/tenant-config/${acme.id}`)
      .set("Cookie", acmeAdminCookie)
      .send({ whatsappAccessToken: "" });

    expect(res.status).toBe(400);
  });
});

describe("DELETE /tenant-config/:tenantId/logo", () => {
  it("sin sesión → 401", async () => {
    const res = await request(app).delete(`/tenant-config/${acme.id}/logo`);
    expect(res.status).toBe(401);
  });

  it("ADMIN sin logo cargado → 404 NO_LOGO_TO_DELETE", async () => {
    const res = await request(app)
      .delete(`/tenant-config/${acme.id}/logo`)
      .set("Cookie", acmeAdminCookie);

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NO_LOGO_TO_DELETE");
  });
});
