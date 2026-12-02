// Catálogo de atributos de variante de Pastaia: "Masa" (clásica, remolacha, albahaca)
// y "Caja" (12, 24, 48 unidades). Sin esto, las `attributes` de las variantes que
// carga ./productos.js serían keys que la tienda no reconoce: `validateAttributes`
// rechaza cualquier key fuera de este catálogo, así que el admin no podría editar una
// variante.
//   node prisma/pastaia/atributos.js
//
// Pastaia es el primer tenant con DOS ejes de variación en el mismo producto (los
// demás registran varios atributos pero cada producto usa uno solo): cada pasta tiene
// 3 masas x 3 cajas = 9 variantes, el producto cartesiano completo.
//
// Va por Prisma y no por `TenantAttributeModel.setup`: ese service es one-time y
// devuelve 409 si el catálogo ya existe (cambiar keys después dejaría inconsistentes
// las variantes ya escritas), lo que haría fallar la segunda corrida del seed. Acá se
// hace upsert por (tenantId, key) — que es exactamente lo mismo mientras las keys no
// cambien, y es lo único que este seed hace.
import "dotenv/config";
import { pathToFileURL } from "node:url";

import prisma from "../../shared/infra/prisma.js";
import { closeRedis } from "../../shared/infra/redis.js";
import { del, delPattern, tenantNs } from "../../shared/infra/cache.js";
import { requireTenant } from "./categorias.js";

// El orden es el de display y el de normalización de las keys en las variantes: por
// eso toda variante queda {"masa": ..., "caja": ...} y no al revés, y `Object.values()`
// downstream (título de MercadoPago, vistas del bot) es estable.
//
// Si las salsas pasan a tener más de un tamaño de pote, el atributo nuevo se suma acá
// (el upsert lo toma sin problema; el one-time no lo bloquea).
const ATRIBUTOS = [
  { key: "masa", label: "Masa", type: "TEXT" },
  { key: "caja", label: "Caja", type: "TEXT" },
];

export async function seedPastaiaAtributos() {
  const tenant = await requireTenant();

  console.log("== Atributos de variante de pastaia ==");

  for (const [position, atributo] of ATRIBUTOS.entries()) {
    const { key, label, type } = atributo;
    await prisma.tenantAttribute.upsert({
      where: { tenantId_key: { tenantId: tenant.id, key } },
      update: { label, type, position },
      create: { tenantId: tenant.id, key, label, type, position },
    });
  }

  // Mismo par de invalidaciones que hace el service al escribir el catálogo: la
  // respuesta de atributos y el shape de opciones/filtros del storefront.
  await del(`${tenantNs(tenant.id)}:attrs`);
  await delPattern(`${tenantNs(tenant.id)}:prod:*`);

  console.log(`  ${ATRIBUTOS.length} atributos: ${ATRIBUTOS.map((a) => a.label).join(", ")}`);
  return ATRIBUTOS;
}

const isDirectRun = import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  seedPastaiaAtributos()
    .then(() => console.log("Listo: atributos de pastaia sincronizados."))
    .catch((err) => {
      console.error(err.message ?? err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeRedis();
      await prisma.$disconnect();
    });
}
