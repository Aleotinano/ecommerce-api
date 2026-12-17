// Catálogo de atributos de variante de Punto Healthy: "Presentación" (packs: x1, x6,
// x12, individual) y "Sabor" (los 10 del Smoothie, los 8 del Express, los 2 del
// Herbal Tea). Sin esto, las `attributes` de las variantes que carga ./productos.js
// serían keys que la tienda no reconoce: `validateAttributes` rechaza cualquier key
// fuera de este catálogo, así que el admin no podría editar una variante.
//   node prisma/punto-healthy/atributos.js
//
// Va por upsert y no por `TenantAttributeModel.replace`: ese service quita los
// atributos que no vienen en la lista, y este seed solo agrega o actualiza. Cada
// categoría usa los atributos que cargan las variantes de sus productos en
// ./catalogo.json.
import "dotenv/config";
import { pathToFileURL } from "node:url";

import prisma from "../../shared/infra/prisma.js";
import { closeRedis } from "../../shared/infra/redis.js";
import { del, delPattern, tenantNs } from "../../shared/infra/cache.js";
import { loadCatalogo, requireTenant } from "./categorias.js";
import { setCategoryAttributes } from "../../modules/catalog/categories/lib/attributes.js";

// El orden es el de display y el de normalización de las keys en las variantes.
const ATRIBUTOS = [
  { key: "presentacion", label: "Presentación", type: "TEXT" },
  { key: "sabor", label: "Sabor", type: "TEXT" },
];

export async function seedPuntoHealthyAtributos() {
  const tenant = await requireTenant();

  console.log("== Atributos de variante de punto-healthy ==");

  for (const [position, atributo] of ATRIBUTOS.entries()) {
    const { key, label, type } = atributo;
    await prisma.tenantAttribute.upsert({
      where: { tenantId_key: { tenantId: tenant.id, key } },
      update: { label, type, position },
      create: { tenantId: tenant.id, key, label, type, position },
    });
  }

  const keysByCategory = new Map();
  for (const producto of loadCatalogo().productos) {
    const keys = keysByCategory.get(producto.category) ?? new Set();
    for (const variant of producto.variants ?? []) {
      for (const key of Object.keys(variant.attributes ?? {})) keys.add(key);
    }
    keysByCategory.set(producto.category, keys);
  }

  for (const [name, keys] of keysByCategory) {
    const category = await prisma.categories.findFirst({ where: { tenantId: tenant.id, name } });
    if (!category) {
      throw new Error(`Categoría "${name}" no encontrada para punto-healthy — corré antes ./categorias.js.`);
    }
    await prisma.$transaction((tx) =>
      setCategoryAttributes(tx, {
        tenantId: tenant.id,
        categoryId: category.id,
        attributeKeys: [...keys],
        confirmHide: true,
      })
    );
  }

  // Mismo par de invalidaciones que hace el service al escribir el catálogo: la
  // respuesta de atributos y el shape de opciones/filtros del storefront.
  await del(`${tenantNs(tenant.id)}:attrs`);
  await delPattern(`${tenantNs(tenant.id)}:prod:*`);
  await delPattern(`${tenantNs(tenant.id)}:cat:*`);

  console.log(`  ${ATRIBUTOS.length} atributos: ${ATRIBUTOS.map((a) => a.label).join(", ")}`);
  return ATRIBUTOS;
}

const isDirectRun = import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  seedPuntoHealthyAtributos()
    .then(() => console.log("Listo: atributos de punto-healthy sincronizados."))
    .catch((err) => {
      console.error(err.message ?? err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeRedis();
      await prisma.$disconnect();
    });
}
