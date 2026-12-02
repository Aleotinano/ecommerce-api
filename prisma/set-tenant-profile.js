// Aplica un PERFIL DE FLUJO DE VENTA a un tenant existente.
//
//   node prisma/set-tenant-profile.js <slug> <perfil>
//   node prisma/set-tenant-profile.js mesa-dulce estandar
//   node prisma/set-tenant-profile.js                     # lista perfiles y tenants
//
// Es la herramienta de operación: estos campos NO se editan desde el panel
// (ver READONLY_TENANT_CONFIG_FIELDS en modules/tenants/tenant-config.schema.js), porque el
// admin del tenant podría trabar pedidos que ya están en curso. Los configuramos
// nosotros, cliente por cliente.
//
// Idempotente: aplicar dos veces el mismo perfil no cambia nada. Solo toca los
// campos del perfil — branding, tema, SEO y contacto quedan intactos.
//
// ASIMETRÍA A PROPÓSITO — la caja solo se prende. `cashRegisterEnabled` es parte
// del perfil (una tienda que vende arranca con caja), pero acá se aplica de forma
// MONÓTONA: si el tenant ya la tiene prendida, ningún perfil se la apaga, ni
// siquiera `carta`. Reaplicar un perfil es una operación que se hace para tocar
// los métodos de pago o la seña, y no puede tener como efecto colateral dejar sin
// módulo de caja a un local con turnos abiertos y movimientos cargados. Para
// apagarla está `prisma/set-cash-register.js <slug> off`, que lo dice en el nombre.
//
// Ojo: NO reescribe órdenes ya creadas. `requiresDeposit`/`depositAmount` son un
// snapshot por orden (ver OrderModel.create), así que activar la seña acá solo
// afecta a los pedidos nuevos. Es a propósito.
import "dotenv/config";
import { pathToFileURL } from "node:url";

import prisma from "../shared/infra/prisma.js";
import { CashRegisterModel } from "../modules/_frozen/cash-register/index.js";
import {
  TENANT_PROFILES,
  TENANT_PROFILE_NAMES,
  resolveProfile,
} from "../modules/tenants/lib/tenant-profiles.js";

const PROFILE_FIELDS = [
  "storeMode",
  "paymentMethodsEnabled",
  "fulfillmentMethodsEnabled",
  "depositEnabled",
  "depositPercentage",
  "cashRegisterEnabled",
];

function formatFlow(config) {
  if (!config) return "(sin config)";
  // El modo va primero y con nombre en castellano: es lo primero que hay que
  // mirar en la lista, porque en "carta" el resto de la línea no gobierna nada.
  return [
    `modo: ${config.storeMode === "MENU" ? "carta (sin carrito)" : "tienda"}`,
    `pagos: ${(config.paymentMethodsEnabled ?? []).join(",") || "—"}`,
    `entregas: ${(config.fulfillmentMethodsEnabled ?? []).join(",") || "—"}`,
    `seña: ${config.depositEnabled ? `sí (${config.depositPercentage}%)` : "no"}`,
    `caja: ${config.cashRegisterEnabled ? "ON" : "off"}`,
  ].join(" | ");
}

async function listAndExit() {
  console.log("Perfiles disponibles:\n");
  for (const [name, values] of Object.entries(TENANT_PROFILES)) {
    console.log(`  ${name.padEnd(22)} ${formatFlow(values)}`);
  }

  const tenants = await prisma.tenant.findMany({
    select: {
      slug: true,
      config: { select: Object.fromEntries(PROFILE_FIELDS.map((f) => [f, true])) },
    },
    orderBy: { id: "asc" },
  });

  console.log("\nTenants y su flujo actual:\n");
  for (const tenant of tenants) {
    console.log(`  ${tenant.slug.padEnd(22)} ${formatFlow(tenant.config)}`);
  }
  console.log("\nUso: node prisma/set-tenant-profile.js <slug> <perfil>");
}

export async function setTenantProfile(slug, profileName) {
  // Lanza con TENANT_PROFILE_UNKNOWN si el nombre no existe: un typo no debería
  // dejar al tenant con la config de otro flujo de negocio.
  const values = resolveProfile(profileName);

  const tenant = await prisma.tenant.findUnique({
    where: { slug },
    select: { id: true, slug: true },
  });

  if (!tenant) {
    throw new Error(`Tenant "${slug}" no encontrado.`);
  }

  const select = Object.fromEntries(PROFILE_FIELDS.map((f) => [f, true]));

  const before = await prisma.tenantConfig.findUnique({
    where: { tenantId: tenant.id },
    select,
  });

  if (!before) {
    throw new Error(
      `El tenant "${slug}" no tiene TenantConfig. Creálo antes (el registro lo crea solo).`
    );
  }

  // La caja solo sube (off -> ON). Si ya está prendida, se saca del `data` y el
  // perfil no la toca: ver la nota de la cabecera.
  const data = { ...values };
  if (before.cashRegisterEnabled) {
    delete data.cashRegisterEnabled;
  }
  const prendiendoCaja = data.cashRegisterEnabled === true;

  const after = await prisma.tenantConfig.update({
    where: { tenantId: tenant.id },
    data,
    select,
  });

  console.log(`Tenant: ${tenant.slug}   Perfil: ${profileName}`);
  console.log(`  antes:   ${formatFlow(before)}`);
  console.log(`  después: ${formatFlow(after)}`);

  // Mismo criterio que el alta y que `set-cash-register.js`: prender el módulo sin
  // etiquetas deja al tenant sin poder clasificar el primer movimiento.
  if (prendiendoCaja) {
    const { created, existing } = await CashRegisterModel.ensureDefaultCategories({
      tenantId: tenant.id,
    });
    console.log(
      created > 0
        ? `  etiquetas sembradas: ${created}`
        : `  etiquetas: ya tenía ${existing}, no se tocaron`
    );
  }

  // El perfil `carta` deja la caja en `false`, pero acá nunca apaga: si el tenant
  // la tenía prendida, lo decimos en vez de que la línea "después" lo contradiga en
  // silencio.
  if (values.cashRegisterEnabled === false && before.cashRegisterEnabled) {
    console.log(
      `
  Nota: el perfil "${profileName}" no usa caja, pero este tenant la tiene
` +
        `  prendida y NO se la apagué. Si hay que apagarla:
` +
        `      node prisma/set-cash-register.js ${tenant.slug} off`
    );
  }

  return after;
}

const isDirectRun = import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  const [slug, profileName] = process.argv.slice(2);

  const run = async () => {
    if (!slug || !profileName) {
      await listAndExit();
      return;
    }
    await setTenantProfile(slug, profileName);
    console.log("\nListo.");
  };

  run()
    .catch((err) => {
      console.error(err.message ?? err);
      if (err.code === "TENANT_PROFILE_UNKNOWN") {
        console.error(`Perfiles válidos: ${TENANT_PROFILE_NAMES.join(", ")}`);
      }
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
