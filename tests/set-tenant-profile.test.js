import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";

const prisma = (await import("../shared/infra/prisma.js")).default;
const { setTenantProfile } = await import("../prisma/set-tenant-profile.js");
const { seedTenants, seedTenantConfig } = await import("./helpers.js");

// La caja es el único campo del perfil que se aplica de forma MONÓTONA: reaplicar
// un perfil puede prenderla, nunca apagarla. El resto del flujo de venta se pisa
// tal cual. Ver la cabecera de prisma/set-tenant-profile.js.

let acme;

beforeAll(async () => {
  ({ acme } = await seedTenants());
  // El script escribe en stdout; en la corrida solo es ruido.
  vi.spyOn(console, "log").mockImplementation(() => {});
});

beforeEach(async () => {
  await prisma.cashCategory.deleteMany({ where: { tenantId: acme.id } });
});

const cajaDe = async (tenantId) =>
  (
    await prisma.tenantConfig.findUnique({
      where: { tenantId },
      select: { cashRegisterEnabled: true },
    })
  ).cashRegisterEnabled;

describe("setTenantProfile", () => {
  it("un perfil de tienda prende la caja y siembra las etiquetas", async () => {
    await seedTenantConfig(acme.id, { cashRegisterEnabled: false });

    await setTenantProfile(acme.slug, "estandar");

    expect(await cajaDe(acme.id)).toBe(true);
    // Sin etiquetas, el primer movimiento no se puede clasificar: prender el
    // módulo y dejar la pantalla vacía es peor que no prenderlo.
    const etiquetas = await prisma.cashCategory.count({
      where: { tenantId: acme.id, isSystem: false },
    });
    expect(etiquetas).toBeGreaterThan(0);
  });

  it("el perfil carta NO apaga una caja prendida", async () => {
    await seedTenantConfig(acme.id, {
      cashRegisterEnabled: true,
      storeMode: "SHOP",
    });

    await setTenantProfile(acme.slug, "carta");

    // El resto del perfil sí se aplica: lo único blindado es la caja.
    const config = await prisma.tenantConfig.findUnique({
      where: { tenantId: acme.id },
      select: { storeMode: true, cashRegisterEnabled: true },
    });
    expect(config.storeMode).toBe("MENU");
    expect(config.cashRegisterEnabled).toBe(true);
  });

  it("el perfil carta deja apagada la caja que ya estaba apagada", async () => {
    await seedTenantConfig(acme.id, { cashRegisterEnabled: false });

    await setTenantProfile(acme.slug, "carta");

    expect(await cajaDe(acme.id)).toBe(false);
    // Y no siembra etiquetas por un módulo que no se prendió.
    expect(await prisma.cashCategory.count({ where: { tenantId: acme.id } })).toBe(0);
  });

  it("reaplicar el mismo perfil no rompe ni duplica etiquetas", async () => {
    await seedTenantConfig(acme.id, { cashRegisterEnabled: false });

    await setTenantProfile(acme.slug, "estandar");
    const primera = await prisma.cashCategory.count({ where: { tenantId: acme.id } });
    await setTenantProfile(acme.slug, "estandar");

    expect(await prisma.cashCategory.count({ where: { tenantId: acme.id } })).toBe(
      primera
    );
    expect(await cajaDe(acme.id)).toBe(true);
  });
});
