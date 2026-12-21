import "dotenv/config";
import { pathToFileURL } from "node:url";

import prisma from "../../shared/infra/prisma.js";
import { closeRedis } from "../../shared/infra/redis.js";
import { ProductModel } from "../../modules/catalog/products/products.service.js";
import { loadCatalogo, requireTenant } from "./categorias.js";

async function categoryIdByName(tenantId, name) {
  const category = await prisma.categories.findFirst({ where: { tenantId, name }, select: { id: true } });
  if (!category) {
    throw new Error(`Categoría "${name}" no encontrada para pastaia — corré antes "pnpm seed:pastaia:categorias".`);
  }
  return category.id;
}

async function productIdByName(tenantId, name) {
  const product = await prisma.product.findFirst({
    where: { tenantId, name, type: "PRODUCTO" },
    select: { id: true },
  });
  if (!product) {
    throw new Error(`Producto "${name}" no encontrado para pastaia — corré antes "pnpm seed:pastaia:productos".`);
  }
  return product.id;
}

export async function seedPastaiaCombos() {
  const tenant = await requireTenant();
  const { promos } = loadCatalogo();

  console.log("== Promos de pastaia ==");

  for (const spec of promos) {
    const categoryId = await categoryIdByName(tenant.id, spec.category);
    const comboOptions = await Promise.all(
      spec.productos.map(async (linea) => ({
        allowedProductId: await productIdByName(tenant.id, linea.product),
        allowedAttributes: linea.fijos ?? null,
        minQty: linea.qty,
        maxQty: linea.qty,
      }))
    );

    const existing = await prisma.product.findFirst({
      where: { tenantId: tenant.id, name: spec.name, type: "COMBO" },
      select: { id: true },
    });

    if (existing) {
      await ProductModel.edit(
        { tenantId: tenant.id, id: existing.id },
        {
          price: spec.price,
          description: spec.description,
          categoryId,
          comboOptions,
          comboCategoryOptions: [],
        }
      );
      console.log(`  -> "${spec.name}" actualizada ($${spec.price})`);
    } else {
      await ProductModel.create({
        tenantId: tenant.id,
        name: spec.name,
        description: spec.description,
        price: spec.price,
        type: "COMBO",
        categoryId,
        comboOptions,
      });
      console.log(`  -> "${spec.name}" creada ($${spec.price})`);
    }
  }

  return promos;
}

const isDirectRun = import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  seedPastaiaCombos()
    .then(() => console.log("Listo: promos de pastaia sincronizadas."))
    .catch((err) => {
      console.error(err.message ?? err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeRedis();
      await prisma.$disconnect();
    });
}
