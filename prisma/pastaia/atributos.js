// Catálogo de atributos de variante de Pastaia: "Relleno" y "Caja" (12, 24, 48 unidades)
// para las pastas, "Sabor" para la salsa y "Tamaño" para las gaseosas. Sin esto,
// las `attributes` de las variantes que carga ./productos.js serían keys que la tienda no reconoce:
// `validateAttributes` rechaza cualquier key fuera de este catálogo.
//   node prisma/pastaia/atributos.js
//
// Cada pasta tiene 4 rellenos x 3 cajas = 12 variantes. La masa ya no es un eje (todo
// es masa clásica); el atributo "masa" puede seguir en la base de una corrida vieja.
//
// Va por upsert y no por `TenantAttributeModel.replace`: ese service quita los
// atributos que no vienen en la lista, y este seed solo agrega o actualiza.
import "dotenv/config";
import { pathToFileURL } from "node:url";

import prisma from "../../shared/infra/prisma.js";
import { closeRedis } from "../../shared/infra/redis.js";
import { del, delPattern, tenantNs } from "../../shared/infra/cache.js";
import { requireTenant } from "./categorias.js";
import { setCategoryAttributes } from "../../modules/catalog/categories/lib/attributes.js";

// El orden es el de display y el de normalización de las keys en las variantes: por
// eso toda variante queda {"relleno": ..., "caja": ...} y no al revés, y `Object.values()`
// downstream (título de MercadoPago, vistas del bot) es estable.
//
const ATRIBUTOS = [
  { key: "relleno", label: "Relleno", type: "TEXT" },
  { key: "caja", label: "Caja", type: "TEXT" },
  { key: "sabor", label: "Sabor", type: "TEXT" },
  { key: "tamano", label: "Tamaño", type: "TEXT" },
];

const ATRIBUTOS_POR_CATEGORIA = {
  Pastas: ["relleno", "caja"],
  Acompañamientos: ["sabor"],
  Gaseosas: ["tamano"],
};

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

  for (const [name, attributeKeys] of Object.entries(ATRIBUTOS_POR_CATEGORIA)) {
    const category = await prisma.categories.findFirst({ where: { tenantId: tenant.id, name } });
    if (!category) {
      throw new Error(`Categoría "${name}" no encontrada para pastaia — corré antes ./categorias.js.`);
    }
    await prisma.$transaction((tx) =>
      setCategoryAttributes(tx, {
        tenantId: tenant.id,
        categoryId: category.id,
        attributeKeys,
        confirmHide: true,
      })
    );
    console.log(`  ${name}: ${attributeKeys.length ? attributeKeys.join(", ") : "sin atributos"}`);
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
