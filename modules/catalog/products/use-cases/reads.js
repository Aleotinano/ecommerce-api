import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";
import { TenantAttributeModel } from "../../../tenants/tenant-attributes.service.js";
import { attachVariantColors } from "../../categories/lib/attributes.js";
import { VARIANT_PRODUCT_TYPES } from "../../../../shared/domain/service-booking.js";
import { wrap, tenantNs } from "../../../../shared/infra/cache.js";
import { hiddenCategoryIds, isInHiddenCategory } from "../../categories/categories.service.js";
import { addDays, startOfDay } from "../../../stats/lib/utils.js";
import { ANGLE_PREDICATES, WINDOW_DAYS } from "../../../_beta/content-suggestions/angles.js";
import {
  PRODUCTS_LIST_TTL,
  PRODUCT_DETAIL_TTL,
  VARIANT_OPTIONS_TTL,
  productsListKey,
  productDetailKey,
  variantOptionsKey,
} from "../lib/cache.js";
import { IN_STOCK, outsideHiddenCategories, buildProductWhere } from "../lib/query.js";

// En modo carta el stock no se usa: filtrarlo dejaría la carta vacía.
async function storeVisibility(tenantId) {
  const [hiddenIds, config] = await Promise.all([
    hiddenCategoryIds(tenantId),
    prisma.tenantConfig.findUnique({
      where: { tenantId },
      select: { showOutOfStock: true, storeMode: true },
    }),
  ]);
  const hidesOutOfStock = config?.storeMode === "SHOP" && !config.showOutOfStock;

  return [outsideHiddenCategories(hiddenIds), hidesOutOfStock ? IN_STOCK : null].filter(Boolean);
}

export async function getAll({
  tenantId,
  name,
  categoryId,
  type,
  variantAttributes,
  minPrice,
  maxPrice,
  isActive,
  limit,
  offset,
  includeInactive = false,
}) {
  const params = {
    name,
    categoryId,
    type,
    variantAttributes,
    minPrice,
    maxPrice,
    isActive,
    limit,
    offset,
  };
  const key = productsListKey(tenantId, params, includeInactive);

  return wrap(key, PRODUCTS_LIST_TTL, async () => {
    const base = { tenantId };

    if (!includeInactive) {
      base.isActive = true;
    } else if (isActive !== undefined) {
      base.isActive = isActive;
    }
    if (name) {
      base.name = { contains: name, mode: "insensitive" };
    }
    if (type) {
      base.type = type;
    }

    if (Array.isArray(categoryId)) {
      if (categoryId.length) base.categoryId = { in: categoryId };
    } else if (categoryId !== undefined) {
      base.categoryId = categoryId;
    }

    const { where, attributeFilter } = buildProductWhere({
      base,
      attributes: variantAttributes,
      minPrice,
      maxPrice,
    });

    if (!includeInactive) {
      where.AND = [...(where.AND ?? []), ...(await storeVisibility(tenantId))];
    }

    const products = await prisma.product.findMany({
      where,
      include: {
        variants: {
          where: attributeFilter,
          orderBy: { id: "asc" },
        },
      },
      take: limit,
      skip: offset,
      orderBy: { id: "asc" },
    });
    return attachVariantColors(tenantId, products);
  });
}

/**
 * Productos destacados por ÁNGULO de marketing (BEST_SELLER, NEW_ARRIVAL, ...).
 * Reusa `ANGLE_PREDICATES` (fuente única compartida con Sugerencias): enriquece el
 * catálogo activo con las unidades vendidas en COMPLETED dentro de la ventana, filtra
 * con el predicado del ángulo y ordena con el sentido de ese ángulo. Devuelve productos
 * completos (con variants) para que el storefront renderice las cartas. Sin cache:
 * depende de ventas, refleja al toque. El precio/stock se resuelven server-side.
 */
export async function getByAngle({ tenantId, angle, limit = 4 }) {
  const predicate = ANGLE_PREDICATES[angle];
  if (!predicate) {
    throw createError("Ángulo inválido", "INVALID_ANGLE", 400);
  }

  const now = new Date();
  const windowStart = startOfDay(addDays(now, -(WINDOW_DAYS - 1)));

  const visibility = await storeVisibility(tenantId);

  const [products, completedOrders] = await Promise.all([
    prisma.product.findMany({
      where: { tenantId, isActive: true, AND: visibility },
      include: {
        variants: { where: { isActive: true }, orderBy: { id: "asc" } },
      },
      orderBy: { id: "asc" },
    }),
    prisma.order.findMany({
      where: {
        tenantId,
        status: "COMPLETED",
        createdAt: { gte: windowStart, lte: now },
      },
      select: {
        orderItems: {
          select: {
            quantity: true,
            productId: true,
            variant: { select: { productId: true } },
          },
        },
      },
    }),
  ]);

  const unitsByProduct = new Map();
  for (const order of completedOrders) {
    for (const item of order.orderItems) {
      const pid = item.productId ?? item.variant?.productId;
      if (pid == null) continue;
      unitsByProduct.set(pid, (unitsByProduct.get(pid) ?? 0) + item.quantity);
    }
  }

  // Sentido de orden por ángulo (mismo criterio que ANGLE_SELECTORS, pero para una lista).
  const sorters = {
    BEST_SELLER: (a, b) => b.units - a.units,
    LOW_STOCK: (a, b) => b.units - a.units,
    NEW_ARRIVAL: (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
    NO_RECENT_SALES: (a, b) => a.id - b.id,
  };
  const sorter = sorters[angle] ?? ((a, b) => a.id - b.id);

  const featured = products
    .map((product) => ({ ...product, units: unitsByProduct.get(product.id) ?? 0 }))
    .filter((product) => predicate(product, now))
    .sort(sorter)
    .slice(0, limit)
    .map(({ units, ...product }) => product);
  return attachVariantColors(tenantId, featured);
}

/**
 * Opciones de filtro del storefront: por cada atributo del catálogo del tenant,
 * los valores distintos en uso por las variantes activas. Devuelve también
 * label/type para que el front arme los filtros sin otra llamada. La agregación
 * es en JS (los valores viven en el JSON `attributes`, no hay `distinct` posible;
 * el volumen por tenant es chico y además va cacheado).
 */
export async function getVariantOptions({ tenantId }) {
  const key = variantOptionsKey(tenantId);

  return wrap(key, VARIANT_OPTIONS_TTL, async () => {
    const [catalog, variants] = await Promise.all([
      TenantAttributeModel.get({ tenantId }),
      prisma.productVariant.findMany({
        where: {
          tenantId,
          isActive: true,
          product: { type: { in: VARIANT_PRODUCT_TYPES } },
        },
        select: { attributes: true, product: { select: { categoryId: true } } },
      }),
    ]);

    const colored = await attachVariantColors(
      tenantId,
      variants.map(({ attributes, product }) => ({
        categoryId: product.categoryId,
        variants: [{ attributes }],
      }))
    );
    const colorsByKey = new Map();
    for (const { variants: [variant] } of colored) {
      for (const [attributeKey, color] of Object.entries(variant.colors ?? {})) {
        if (!colorsByKey.has(attributeKey)) colorsByKey.set(attributeKey, {});
        colorsByKey.get(attributeKey)[variant.attributes[attributeKey]] ??= color;
      }
    }

    const valuesByKey = new Map(catalog.map((attribute) => [attribute.key, new Set()]));
    for (const variant of variants) {
      for (const [key, value] of Object.entries(variant.attributes ?? {})) {
        valuesByKey.get(key)?.add(value);
      }
    }

    return {
      attributes: catalog.map((attribute) => ({
        key: attribute.key,
        label: attribute.label,
        type: attribute.type,
        ...(attribute.type === "COLOR" ? { colors: colorsByKey.get(attribute.key) ?? {} } : {}),
        values: [...valuesByKey.get(attribute.key)].sort((a, b) =>
          a.localeCompare(b)
        ),
      })),
    };
  });
}

/**
 * Agregados del catálogo para las stat cards del header de Productos. El stock de
 * PRODUCTO siempre vive en sus `ProductVariant` (nunca en columnas de Product);
 * COMBO y SERVICIO no tienen stock propio (se excluyen de bajo/sin stock, pero
 * cuentan en total/activos).
 */
export async function getStats({ tenantId, lowStockThreshold = 5 }) {
  const key = `${tenantNs(tenantId)}:prod:stats:${lowStockThreshold}`;

  return wrap(key, PRODUCTS_LIST_TTL, async () => {
    const [total, activeProducts, stockByProduct] = await Promise.all([
      prisma.product.count({ where: { tenantId } }),
      prisma.product.findMany({
        where: { tenantId, isActive: true },
        select: { id: true, type: true },
      }),
      prisma.productVariant.groupBy({
        by: ["productId"],
        where: {
          tenantId,
          isActive: true,
          product: { isActive: true, type: "PRODUCTO" },
        },
        _sum: { stock: true },
      }),
    ]);

    const stockOf = new Map(
      stockByProduct.map((row) => [row.productId, row._sum.stock ?? 0])
    );

    let lowStock = 0;
    let outOfStock = 0;
    for (const product of activeProducts) {
      if (product.type !== "PRODUCTO") continue;

      const stock = stockOf.get(product.id) ?? 0;

      if (stock === 0) outOfStock += 1;
      else if (stock <= lowStockThreshold) lowStock += 1;
    }

    return {
      total,
      active: activeProducts.length,
      lowStock,
      outOfStock,
      lowStockThreshold,
    };
  });
}

/**
 * `onlyAvailable` es la lectura de la tienda: un producto desactivado, o de una
 * categoría que la tienda no muestra, no existe. El panel lo sigue viendo.
 */
export async function getById({ tenantId, id, onlyAvailable = false }) {
  const product = await getDetail({ tenantId, id });

  if (onlyAvailable) {
    const hidden = await hiddenCategoryIds(tenantId);
    if (!product.isActive || isInHiddenCategory(product, hidden)) {
      throw createError("Producto no encontrado", "PRODUCT_NOT_FOUND", 404);
    }
  }

  return product;
}

export async function getDetail({ tenantId, id }) {
  const key = productDetailKey(tenantId, id);

  return wrap(key, PRODUCT_DETAIL_TTL, async () => {
    const product = await prisma.product.findFirst({
      where: { id, tenantId },
      include: {
        variants: {
          where: { isActive: true },
          orderBy: { id: "asc" },
        },
        discountLinks: {
          where: { discount: { isActive: true } },
          include: { discount: { include: { tiers: { orderBy: { minQty: "asc" } } } } },
        },
      },
    });

    if (!product) {
      throw createError("Producto no encontrado", "PRODUCT_NOT_FOUND", 404);
    }

    const [{ discountLinks, ...rest }] = await attachVariantColors(tenantId, [product]);
    const activeDiscountLink = discountLinks[0] ?? null;

    return {
      ...rest,
      activePromo: activeDiscountLink
        ? {
            id: activeDiscountLink.discount.id,
            name: activeDiscountLink.discount.name,
            tiers: activeDiscountLink.discount.tiers,
          }
        : null,
    };
  });
}

export async function getByIdForManagement({ tenantId, id }) {
  const product = await prisma.product.findFirst({
    where: { id, tenantId },
    include: {
      variants: {
        orderBy: { id: "asc" },
      },
    },
  });

  if (!product) {
    throw createError("Producto no encontrado", "PRODUCT_NOT_FOUND", 404);
  }

  const [colored] = await attachVariantColors(tenantId, [product]);
  return colored;
}
