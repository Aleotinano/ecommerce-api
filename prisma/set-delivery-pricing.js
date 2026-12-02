// Habilita (o apaga) el COBRO DE ENVÍO POR DISTANCIA de un tenant.
//
//   node prisma/set-delivery-pricing.js <slug> on|off
//   node prisma/set-delivery-pricing.js mesa-dulce on
//   node prisma/set-delivery-pricing.js                  # lista el estado de cada tenant
//
// Va por script y no por endpoint, igual que la caja (set-cash-register.js) y los
// perfiles de flujo: cualquier ruta con `requirePermission(PERMISSIONS.CONFIGURACION)` se la puede
// pegar el admin del tenant, y este flag decide si una orden DELIVERY del
// checkout se puede confirmar sin coordenadas y si cobra según los escalones.
//
// Prenderlo EXIGE que el tenant ya tenga cargado el origen (deliveryOriginLat/
// Lng, vía PATCH /tenant-config/:tenantId, que sí es editable) y al menos un
// escalón de precio (PUT /delivery/tiers). Sin las dos cosas el checkout
// rechazaría TODA dirección con OUT_OF_DELIVERY_RANGE o
// DELIVERY_PRICING_NOT_CONFIGURED — un tenant sin ventas de delivery de un día
// para el otro. Se avisa acá en vez de dejar que el CHECK de la DB lo frene con
// un error que nadie va a leer.
import "dotenv/config";
import { pathToFileURL } from "node:url";

import prisma from "../shared/infra/prisma.js";

async function listAndExit() {
  const tenants = await prisma.tenant.findMany({
    select: {
      slug: true,
      config: {
        select: {
          deliveryPricingEnabled: true,
          deliveryOriginLat: true,
          deliveryOriginLng: true,
        },
      },
      _count: { select: { deliveryTiers: true } },
    },
    orderBy: { id: "asc" },
  });

  console.log("Tenants y estado del cobro de envío por distancia:\n");
  for (const tenant of tenants) {
    const estado = tenant.config?.deliveryPricingEnabled ? "ON " : "off";
    const origen = tenant.config?.deliveryOriginLat != null ? "sí" : "no";
    console.log(
      `  ${tenant.slug.padEnd(22)} ${estado}   ` +
        `origen: ${origen}   escalones: ${tenant._count.deliveryTiers}`
    );
  }
  console.log("\nUso: node prisma/set-delivery-pricing.js <slug> on|off");
}

export async function setDeliveryPricing(slug, enabled) {
  const tenant = await prisma.tenant.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });

  if (!tenant) {
    throw new Error(`Tenant "${slug}" no encontrado.`);
  }

  const before = await prisma.tenantConfig.findUnique({
    where: { tenantId: tenant.id },
    select: { deliveryPricingEnabled: true, deliveryOriginLat: true, deliveryOriginLng: true },
  });

  if (!before) {
    throw new Error(
      `El tenant "${slug}" no tiene TenantConfig. Creála antes (el registro lo hace solo).`
    );
  }

  if (enabled && before.deliveryOriginLat == null) {
    throw new Error(
      `El tenant "${slug}" todavía no tiene cargado el origen de envío ` +
        `(deliveryOriginLat/Lng). Cargalo primero con PATCH /tenant-config/${tenant.id}.`
    );
  }

  if (enabled) {
    const tierCount = await prisma.deliveryTier.count({ where: { tenantId: tenant.id } });
    if (tierCount === 0) {
      throw new Error(
        `El tenant "${slug}" no tiene escalones de precio cargados. ` +
          `Cargalos primero con PUT /delivery/tiers.`
      );
    }
  }

  const after = await prisma.tenantConfig.update({
    where: { tenantId: tenant.id },
    data: { deliveryPricingEnabled: enabled },
    select: { deliveryPricingEnabled: true },
  });

  console.log(`Tenant: ${tenant.slug}`);
  console.log(`  envío antes:   ${before.deliveryPricingEnabled ? "ON" : "off"}`);
  console.log(`  envío después: ${after.deliveryPricingEnabled ? "ON" : "off"}`);

  return after;
}

const isDirectRun = import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  const [slug, estado] = process.argv.slice(2);

  const run = async () => {
    if (!slug || !estado) {
      await listAndExit();
      return;
    }

    if (!["on", "off"].includes(estado)) {
      throw new Error(`Estado inválido: "${estado}". Usá "on" u "off".`);
    }

    await setDeliveryPricing(slug, estado === "on");
    console.log("\nListo.");
  };

  run()
    .catch((err) => {
      console.error(err.message ?? err);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
