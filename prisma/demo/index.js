// Tenant de demo para el portfolio: una tostaduría inventada con catálogo, un combo
// y órdenes en todos los estados del ciclo, más un admin de solo-demo.
//   pnpm seed:demo
//
// NO usa `pnpm seed` (hace TRUNCATE de toda la base): toca únicamente el tenant
// `demo`, así que se puede correr en producción al lado de los tenants reales.
//
// Re-correrlo es la forma de "resetear" la demo después de que la usen visitantes:
//   - catálogo y config vuelven a lo de este archivo (upsert por SKU / nombre),
//     con los productos reactivados y el stock repuesto;
//   - lo que hayan creado los visitantes (productos, variantes, categorías) se
//     borra, igual que sus carritos;
//   - todas las órdenes del tenant se borran y las del seed se recrean con fechas
//     relativas a hoy, para que el tablero nunca se vea viejo;
//   - con DEMO_ADMIN_PASSWORD, la contraseña del admin vuelve a esa, por si alguien
//     la cambió desde el panel.
//
// El tenant queda con `isDemo`: el panel no deja tocar equipo ni configuración ni
// subir archivos. Para cargar las fotos del catálogo, correrlo una vez con
// DEMO_UNLOCK=1, subirlas desde el panel y volver a correrlo sin la variable: las
// fotos sobreviven al reset porque el upsert no toca `imageUrl`.
//
// La contraseña nunca va por argumento (queda en el historial del shell). Sin
// DEMO_ADMIN_PASSWORD, el alta genera una y la imprime una sola vez.
import "dotenv/config";
import { randomBytes } from "node:crypto";

import prisma from "../../shared/infra/prisma.js";
import { closeRedis } from "../../shared/infra/redis.js";
import { del, delPattern, tenantNs } from "../../shared/infra/cache.js";
import { hashPassword } from "../../shared/utils/password.js";
import { UserModel } from "../../modules/auth/users.service.js";
import { registerSchema } from "../../modules/auth/auth.schema.js";
import { CategoryModel } from "../../modules/catalog/categories/categories.service.js";
import { setCategoryAttributes } from "../../modules/catalog/categories/lib/attributes.js";
import {
  ProductModel,
  invalidateProductsCache,
} from "../../modules/catalog/products/products.service.js";
import { seedOrdersForUser } from "../lib/seed-helpers.js";

const TENANT_NAME = "Demo";
const TENANT_SLUG = "demo";
const ADMIN_EMAIL = process.env.DEMO_ADMIN_EMAIL || "admin@demo.test";
const ADMIN_USERNAME = "demo";
const ORDER_TAG = "seed-demo-";
const STOCK = 50;

const CONFIG = {
  storeName: "Tostadero de Barrio",
  storeTagline: "Café de especialidad tostado cada semana",
  storeDescription:
    "Tienda de demostración. Café en grano o molido a tu gusto, pastelería del día y accesorios para prepararlo en casa. Los pedidos y los datos de esta tienda son de prueba.",
  seoTitle: "Tostadero de Barrio — tienda de demostración",
  seoDescription:
    "Tienda de demostración: café de especialidad, pastelería y accesorios, con retiro o envío y pago en efectivo o transferencia.",
  shippingPolicy: "Envíos en el día dentro de la zona de demo. También podés retirar por el local.",
  contactAddress: "Dirección de ejemplo 1234 (tienda de demostración)",
  currency: "ARS",
  locale: "es-AR",
  customerPhoneCountry: "54",
  showOutOfStock: true,
  // Caja y despacho están congelados en el MVP. Con la caja prendida y sin turno
  // abierto, completar una orden da 409: la demo se trabaría en el primer cobro.
  cashRegisterEnabled: false,
};

const ATRIBUTOS = [
  { key: "peso", label: "Peso", type: "TEXT" },
  { key: "molienda", label: "Molienda", type: "TEXT" },
  { key: "color", label: "Color", type: "TEXT" },
];

const CATEGORIAS = [
  { name: "Café en grano", icon: "coffee", position: 0, type: "PRODUCTO",
    description: "Orígenes y blends tostados esta semana." },
  { name: "Pastelería", icon: "croissant", position: 1, type: "PRODUCTO",
    description: "Lo que sale del horno cada mañana." },
  { name: "Accesorios", icon: "cup-soda", position: 2, type: "PRODUCTO",
    description: "Para preparar en casa." },
  { name: "Combos", icon: "gift", position: 3, type: "COMBO",
    description: "Armá tu desayuno y ahorrá." },
];

const PESOS = [
  { label: "250 g", code: "250", factor: 1 },
  { label: "500 g", code: "500", factor: 1.85 },
  { label: "1 kg", code: "1K", factor: 3.4 },
];
const MOLIENDAS = [
  { label: "En grano", code: "G" },
  { label: "Espresso", code: "E" },
  { label: "Filtro", code: "F" },
];

const redondear = (n) => Math.round(n / 100) * 100;

function cafe({ name, code, description, base }) {
  return {
    name,
    category: "Café en grano",
    description,
    variants: PESOS.flatMap((peso, i) =>
      MOLIENDAS.map((molienda, j) => ({
        sku: `CAF-${code}-${peso.code}-${molienda.code}`,
        attributes: { peso: peso.label, molienda: molienda.label },
        price: redondear(base * peso.factor),
        isDefault: i === 0 && j === 0,
      }))
    ),
  };
}

function simple({ name, category, description, sku, price }) {
  return { name, category, description, variants: [{ sku, attributes: {}, price, isDefault: true }] };
}

function conColores({ name, category, description, code, price, colores }) {
  return {
    name,
    category,
    description,
    variants: colores.map((color, i) => ({
      sku: `${code}-${color.toUpperCase().slice(0, 3)}`,
      attributes: { color },
      price,
      isDefault: i === 0,
    })),
  };
}

const PRODUCTOS = [
  cafe({ name: "Colombia Huila", code: "COL", base: 9500,
    description: "Lavado, tueste medio. Notas a caramelo, manzana roja y cacao." }),
  cafe({ name: "Brasil Cerrado", code: "BRA", base: 8900,
    description: "Natural, tueste medio-oscuro. Cuerpo alto, avellanas y chocolate con leche." }),
  cafe({ name: "Etiopía Yirgacheffe", code: "ETI", base: 11200,
    description: "Lavado, tueste claro. Floral, bergamota y durazno. Ideal para filtro." }),
  cafe({ name: "Blend de la casa", code: "BLD", base: 8400,
    description: "Brasil y Colombia. Pensado para espresso y para cortar con leche." }),

  simple({ name: "Medialunas de manteca x6", category: "Pastelería", sku: "PAS-MED-6", price: 4800,
    description: "Hojaldradas, con almíbar." }),
  simple({ name: "Budín de limón", category: "Pastelería", sku: "PAS-BUD-LIM", price: 7900,
    description: "Con glaseado de limón. Rinde 8 porciones." }),
  simple({ name: "Cookies de chocolate x4", category: "Pastelería", sku: "PAS-COO-4", price: 5200,
    description: "Con chips de chocolate semiamargo." }),
  simple({ name: "Alfajores de maicena x6", category: "Pastelería", sku: "PAS-ALF-6", price: 6000,
    description: "Con dulce de leche y coco rallado." }),

  conColores({ name: "Prensa francesa 600 ml", category: "Accesorios", code: "ACC-PRE", price: 28000,
    colores: ["Negro", "Acero"], description: "Vidrio borosilicato y filtro de acero inoxidable." }),
  conColores({ name: "Taza de cerámica 350 ml", category: "Accesorios", code: "ACC-TAZ", price: 9900,
    colores: ["Blanco", "Verde", "Terracota"], description: "Esmaltada a mano. Apta lavavajillas." }),
  simple({ name: "Filtros de papel x100", category: "Accesorios", sku: "ACC-FIL-100", price: 4500,
    description: "Para cafeteras de filtro y conos tamaño 02." }),
];

const COMBO = {
  name: "Desayuno para dos",
  category: "Combos",
  description: "Medialunas y una cosa dulce más, a elección.",
  price: 9900,
  comboMinItems: 2,
  comboMaxItems: 2,
  options: [
    { product: "Medialunas de manteca x6", minQty: 1, maxQty: 1 },
    { product: "Budín de limón", minQty: 0, maxQty: 1 },
    { product: "Cookies de chocolate x4", minQty: 0, maxQty: 1 },
    { product: "Alfajores de maicena x6", minQty: 0, maxQty: 1 },
  ],
};

// Una orden por situación que el panel tiene que saber mostrar: bloqueada por la
// transferencia, lista para preparar, en cada estado del ciclo y cancelada.
const ORDERS = [
  { status: "NEW", daysAgo: 0, paymentMethod: "TRANSFER", fulfillmentMethod: "PICKUP",
    contactName: "Lucía Fernández", contactPhone: "11 5555-0101",
    items: [{ sku: "CAF-ETI-250-F", quantity: 2 }, { sku: "ACC-FIL-100", quantity: 1 }] },
  { status: "NEW", daysAgo: 0, paymentMethod: "CASH", fulfillmentMethod: "DELIVERY", deliveryFee: 2500,
    addressText: "Calle de ejemplo 742, depto 3B",
    contactName: "Martín Gómez", contactPhone: "11 5555-0102",
    items: [{ sku: "CAF-BLD-500-E", quantity: 1 }, { sku: "PAS-MED-6", quantity: 2 }] },
  { status: "PROCESSING", daysAgo: 1, paymentMethod: "TRANSFER", fulfillmentMethod: "PICKUP",
    contactName: "Sofía Ruiz", contactPhone: "11 5555-0103",
    items: [{ sku: "CAF-COL-1K-G", quantity: 1 }] },
  { status: "READY", daysAgo: 1, paymentMethod: "CASH", fulfillmentMethod: "PICKUP",
    contactName: "Diego Herrera", contactPhone: "11 5555-0104",
    items: [{ sku: "ACC-PRE-NEG", quantity: 1 }, { sku: "CAF-BRA-250-F", quantity: 1 }] },
  { status: "COMPLETED", daysAgo: 2, paymentMethod: "MIXED", fulfillmentMethod: "DELIVERY", deliveryFee: 2500,
    addressText: "Pasaje de prueba 55",
    contactName: "Valentina Sosa", contactPhone: "11 5555-0105",
    items: [{ sku: "ACC-TAZ-TER", quantity: 2 }, { sku: "CAF-COL-500-E", quantity: 1 }] },
  { status: "COMPLETED", daysAgo: 3, paymentMethod: "CASH", fulfillmentMethod: "PICKUP",
    contactName: "Tomás Acosta", contactPhone: "11 5555-0106",
    items: [{ sku: "PAS-BUD-LIM", quantity: 1 }, { sku: "PAS-ALF-6", quantity: 1 }] },
  { status: "COMPLETED", daysAgo: 5, paymentMethod: "TRANSFER", fulfillmentMethod: "PICKUP",
    contactName: "Camila Torres", contactPhone: "11 5555-0107",
    items: [{ sku: "CAF-ETI-500-G", quantity: 1 }, { sku: "CAF-BLD-250-G", quantity: 2 }] },
  { status: "CANCELLED", daysAgo: 4, paymentMethod: "CASH", fulfillmentMethod: "PICKUP",
    contactName: "Joaquín Romero", contactPhone: "11 5555-0108",
    items: [{ sku: "PAS-COO-4", quantity: 3 }] },
];

async function ensureTenant() {
  const password = process.env.DEMO_ADMIN_PASSWORD;
  const existing = await prisma.tenant.findUnique({ where: { slug: TENANT_SLUG } });

  if (!existing) {
    const generated = password ?? randomBytes(18).toString("base64url");
    const input = registerSchema.parse({
      username: ADMIN_USERNAME,
      email: ADMIN_EMAIL,
      tenantName: TENANT_NAME,
      password: generated,
    });
    const { tenant, user } = await UserModel.register({ ...input, profile: "estandar", trusted: true });
    if (tenant.slug !== TENANT_SLUG) {
      throw new Error(`El alta generó el slug "${tenant.slug}" en vez de "${TENANT_SLUG}".`);
    }
    console.log(`  tenant "${TENANT_SLUG}" creado (id ${tenant.id}), admin <${user.email}>`);
    if (!password) {
      console.log(`  contraseña generada: ${generated}\n  ↑ no queda guardada: copiala ahora o fijá DEMO_ADMIN_PASSWORD.`);
    }
    return { tenant, admin: user };
  }

  const admin = await prisma.user.findFirst({
    where: { tenantId: existing.id, role: "ADMIN" },
    orderBy: { id: "asc" },
  });
  if (!admin) throw new Error(`El tenant "${TENANT_SLUG}" existe pero no tiene ADMIN.`);

  if (password) {
    await prisma.user.update({
      where: { id: admin.id },
      data: { password: await hashPassword(password), isActive: true },
    });
    console.log(`  contraseña de <${admin.email}> restablecida desde DEMO_ADMIN_PASSWORD`);
  }
  return { tenant: existing, admin };
}

async function setDemoLock(tenantId) {
  const isDemo = process.env.DEMO_UNLOCK !== "1";
  await prisma.tenant.update({ where: { id: tenantId }, data: { isDemo } });
  console.log(isDemo ? "  modo demo: activo" : "  modo demo: DESBLOQUEADO (volver a correr sin DEMO_UNLOCK)");
}

async function seedConfig(tenantId) {
  await prisma.tenantConfig.upsert({
    where: { tenantId },
    update: CONFIG,
    create: { tenantId, ...CONFIG },
  });
  await del(`${tenantNs(tenantId)}:config`);
  console.log(`  config "${CONFIG.storeName}"`);
}

async function seedAtributos(tenantId) {
  // Upsert por Prisma y no `TenantAttributeModel.replace`, que quita los atributos
  // que no vienen en la lista.
  for (const [position, { key, label, type }] of ATRIBUTOS.entries()) {
    await prisma.tenantAttribute.upsert({
      where: { tenantId_key: { tenantId, key } },
      update: { label, type, position },
      create: { tenantId, key, label, type, position },
    });
  }
  await del(`${tenantNs(tenantId)}:attrs`);
  console.log(`  ${ATRIBUTOS.length} atributos`);
}

async function seedCategorias(tenantId) {
  const idByName = new Map();
  for (const spec of CATEGORIAS) {
    const existing = await prisma.categories.findFirst({ where: { tenantId, name: spec.name } });
    const category = existing
      ? await CategoryModel.edit({
          tenantId,
          id: existing.id,
          description: spec.description,
          icon: spec.icon,
          position: spec.position,
          isActive: true,
        })
      : await CategoryModel.create({ tenantId, ...spec, parentId: null });
    idByName.set(spec.name, category.id);
  }
  console.log(`  ${CATEGORIAS.length} categorías`);
  return idByName;
}

async function seedAtributosPorCategoria(tenantId, categoryIds) {
  const keysByCategory = new Map();
  for (const spec of PRODUCTOS) {
    const keys = keysByCategory.get(spec.category) ?? new Set();
    for (const variant of spec.variants) {
      for (const key of Object.keys(variant.attributes ?? {})) keys.add(key);
    }
    keysByCategory.set(spec.category, keys);
  }
  for (const [name, keys] of keysByCategory) {
    await prisma.$transaction((tx) =>
      setCategoryAttributes(tx, {
        tenantId,
        categoryId: categoryIds.get(name),
        attributeKeys: [...keys],
        confirmHide: true,
      })
    );
  }
  await del(`${tenantNs(tenantId)}:attrs`);
  await delPattern(`${tenantNs(tenantId)}:cat:*`);
}

async function seedProductos(tenantId, categoryIds) {
  let variantes = 0;
  const productIds = [];
  for (const spec of PRODUCTOS) {
    const categoryId = categoryIds.get(spec.category);
    const principal = spec.variants.find((v) => v.isDefault);
    const existente = await prisma.productVariant.findUnique({
      where: { tenantId_sku: { tenantId, sku: principal.sku } },
      select: { productId: true },
    });

    const product = existente
      ? await prisma.product.update({
          where: { id: existente.productId },
          data: { name: spec.name, description: spec.description, categoryId, isActive: true },
        })
      : await prisma.product.create({
          data: {
            tenantId,
            name: spec.name,
            description: spec.description,
            type: "PRODUCTO",
            price: null,
            categoryId,
            isActive: true,
          },
        });
    productIds.push(product.id);

    for (const variant of spec.variants) {
      const data = { attributes: variant.attributes, price: variant.price, stock: STOCK, isActive: true };
      await prisma.productVariant.upsert({
        where: { tenantId_sku: { tenantId, sku: variant.sku } },
        update: data,
        create: { ...data, tenantId, productId: product.id, sku: variant.sku, isDefault: variant.isDefault },
      });
      variantes += 1;
    }
  }
  console.log(`  ${PRODUCTOS.length} productos, ${variantes} variantes (stock ${STOCK} cada una)`);
  return productIds;
}

async function seedCombo(tenantId, categoryIds) {
  const comboOptions = [];
  for (const option of COMBO.options) {
    const product = await prisma.product.findFirst({
      where: { tenantId, name: option.product, type: "PRODUCTO" },
      select: { id: true },
    });
    comboOptions.push({ allowedProductId: product.id, minQty: option.minQty, maxQty: option.maxQty });
  }

  const fields = {
    description: COMBO.description,
    categoryId: categoryIds.get(COMBO.category),
    price: COMBO.price,
    type: "COMBO",
    comboMinItems: COMBO.comboMinItems,
    comboMaxItems: COMBO.comboMaxItems,
    comboOptions,
    comboCategoryOptions: [],
  };

  // Por el service y no por Prisma: es el que arma y valida la whitelist igual que
  // si el combo se hubiera cargado desde el panel.
  const existing = await prisma.product.findFirst({ where: { tenantId, name: COMBO.name } });
  const combo = existing
    ? await ProductModel.edit({ tenantId, id: existing.id }, { ...fields, isActive: true })
    : await ProductModel.create({ tenantId, name: COMBO.name, ...fields });
  console.log(`  combo "${COMBO.name}"`);
  return combo.id;
}

// Se borra y no se desactiva: desactivado seguía acumulando filas con lo que cada
// visitante escribió. Las órdenes y los carritos van primero porque sus líneas
// apuntan a esos productos; las del seed se recrean después en `seedOrdenes`.
async function limpiarVisitantes(tenantId, { productIds, categoryIds }) {
  const ordenes = await prisma.order.deleteMany({ where: { tenantId } });
  await prisma.cartItem.deleteMany({ where: { cart: { tenantId } } });
  const carritos = await prisma.cart.deleteMany({ where: { tenantId } });

  const skus = PRODUCTOS.flatMap((p) => p.variants.map((v) => v.sku));
  const variantes = await prisma.productVariant.deleteMany({
    where: { tenantId, productId: { in: productIds }, sku: { notIn: skus } },
  });
  const productos = await prisma.product.deleteMany({
    where: { tenantId, id: { notIn: productIds } },
  });
  const categorias = await prisma.categories.deleteMany({
    where: { tenantId, id: { notIn: categoryIds } },
  });

  console.log(
    `  de visitantes: ${productos.count} productos, ${variantes.count} variantes y ${categorias.count} categorías borrados; ${ordenes.count} órdenes y ${carritos.count} carritos borrados`
  );
}

async function seedOrdenes(tenantId, adminId) {
  const created = await seedOrdersForUser({
    tenantId,
    userId: null,
    orders: ORDERS,
    depositPercentage: 0,
    reviewerId: adminId,
    tag: ORDER_TAG,
  });

  // El helper crea órdenes de mostrador (origin ADMIN). Las de la demo son de la
  // tienda: en NEW tienen que verse sin aceptar, y las que ya pasaron a producción
  // tienen que tener quién las aceptó, como si alguien hubiera apretado Preparar.
  const ids = created.map((o) => o.id);
  await prisma.order.updateMany({ where: { id: { in: ids } }, data: { origin: "STORE" } });
  for (const order of created) {
    if (order.status === "NEW" || order.status === "CANCELLED") continue;
    await prisma.order.update({
      where: { id: order.id },
      data: { reviewedById: adminId, reviewedAt: new Date(order.createdAt.getTime() + 15 * 60 * 1000) },
    });
  }
  await prisma.orderStatusHistory.updateMany({
    where: { orderId: { in: ids }, toStatus: { not: "NEW" } },
    data: { changedById: adminId },
  });

  console.log(`  ${created.length} órdenes`);
}

async function main() {
  console.log(`== Tenant demo (${TENANT_SLUG}) ==`);
  const { tenant, admin } = await ensureTenant();

  await setDemoLock(tenant.id);
  await seedConfig(tenant.id);
  await seedAtributos(tenant.id);
  const categoryIds = await seedCategorias(tenant.id);
  await seedAtributosPorCategoria(tenant.id, categoryIds);
  const productIds = await seedProductos(tenant.id, categoryIds);
  productIds.push(await seedCombo(tenant.id, categoryIds));
  await limpiarVisitantes(tenant.id, { productIds, categoryIds: [...categoryIds.values()] });
  await invalidateProductsCache(tenant.id);
  await delPattern(`${tenantNs(tenant.id)}:cat:*`);
  await seedOrdenes(tenant.id, admin.id);
}

main()
  .then(() => console.log("Listo: demo sincronizada."))
  .catch((err) => {
    console.error(err.message ?? err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeRedis();
    await prisma.$disconnect();
  });
