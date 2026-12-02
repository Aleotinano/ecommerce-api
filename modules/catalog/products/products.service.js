import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { deleteCloudinaryImage } from "../../../shared/storage/images.js";
import { generateUniqueVariantSku } from "./sku.js";
import { TenantAttributeModel } from "../../tenants/tenant-attributes.service.js";
import { DEFAULT_SALE_UNIT } from "../../../shared/domain/sale-unit.js";
import { usesVariants, VARIANT_PRODUCT_TYPES } from "../../../shared/domain/service-booking.js";
import { wrap, delPattern, hashParams, tenantNs } from "../../../shared/infra/cache.js";
import { hiddenCategoryIds, isInHiddenCategory } from "../categories/categories.service.js";
import { addDays, startOfDay } from "../../stats/utils.js";
import {
  ANGLE_PREDICATES,
  WINDOW_DAYS,
} from "../../_beta/content-suggestions/angles.js";

const PRODUCTS_LIST_TTL = 180;
const PRODUCT_DETAIL_TTL = 300;
const VARIANT_OPTIONS_TTL = 600;

function productsListKey(tenantId, params, isAdmin) {
  const filteredParams = { ...params, includeInactive: isAdmin };
  return `${tenantNs(tenantId)}:prod:list:${hashParams(filteredParams)}`;
}

function productDetailKey(tenantId, productId) {
  return `${tenantNs(tenantId)}:prod:detail:${productId}`;
}

function variantOptionsKey(tenantId) {
  return `${tenantNs(tenantId)}:prod:options`;
}

export async function invalidateProductsCache(tenantId) {
  await delPattern(`${tenantNs(tenantId)}:prod:*`);
}

// Filtro de atributos de variante (pares key->valor del catálogo del tenant, ej:
// {"color":"#fff"} o {"sabor":"chocolate"}). Se usa tanto para decidir qué productos
// matchean como para qué variantes incluir en la respuesta. Cada par se traduce a un
// filtro JSON path de Postgres sobre `ProductVariant.attributes` (match exacto,
// case-sensitive — mismo contrato que tenían las columnas color/size).
const buildVariantAttributeFilter = (attributes = {}) => {
  const filter = { isActive: true };
  const entries = Object.entries(attributes);
  if (entries.length) {
    filter.AND = entries.map(([key, value]) => ({
      attributes: { path: [key], equals: value },
    }));
  }
  return filter;
};

// Sin `NOT IN` a secas: en SQL un `categoryId` NULL no pasa un NOT IN y los
// productos sin categoría desaparecerían.
const outsideHiddenCategories = (hiddenIds) =>
  hiddenIds.length
    ? { OR: [{ categoryId: null }, { categoryId: { notIn: hiddenIds } }] }
    : null;

const buildPriceRange = ({ minPrice, maxPrice }) => {
  const range = {};
  if (minPrice !== undefined) range.gte = minPrice;
  if (maxPrice !== undefined) range.lte = maxPrice;
  return Object.keys(range).length ? range : null;
};

// Construye el WHERE de producto por tipo: PRODUCTO/SERVICIO resuelven precio/atributos
// contra ProductVariant (siempre tienen >=1); COMBO contra `Product.price` (su precio
// fijo, no tiene atributos de variante).
const buildProductWhere = ({ base, attributes, minPrice, maxPrice }) => {
  const where = { ...base };
  const attributeFilter = buildVariantAttributeFilter(attributes);
  const hasAttributeFilter = Object.keys(attributes ?? {}).length > 0;
  const priceRange = buildPriceRange({ minPrice, maxPrice });
  const and = [];

  if (hasAttributeFilter) {
    and.push({ type: { in: VARIANT_PRODUCT_TYPES }, variants: { some: attributeFilter } });
  }

  if (priceRange) {
    and.push({
      OR: [
        // PRODUCTO/SERVICIO: precio de alguna variante activa (que además matchee el
        // filtro de atributos si hay).
        {
          type: { in: VARIANT_PRODUCT_TYPES },
          variants: { some: { ...attributeFilter, price: priceRange } },
        },
        // COMBO: precio fijo del combo. No aplica si hay filtro de atributos (un
        // combo no tiene atributos de variante).
        ...(hasAttributeFilter ? [] : [{ type: "COMBO", price: priceRange }]),
      ],
    });
  }

  if (and.length) {
    where.AND = and;
  }

  return { where, attributeFilter };
};

const ensureCategoryFitsProduct = async (tenantId, categoryId, productType) => {
  if (categoryId === undefined || categoryId === null) return;

  const category = await prisma.categories.findFirst({
    where: { id: categoryId, tenantId },
    select: { id: true, type: true },
  });

  if (!category) {
    throw createError("La categoría no existe", "CATEGORY_NOT_FOUND", 404);
  }

  if (category.type !== productType) {
    const error = createError(
      "La categoría no es del mismo tipo que el producto",
      "CATEGORY_TYPE_MISMATCH",
      400
    );
    error.details = { categoryType: category.type, productType };
    throw error;
  }
};

// Combos: miembros explícitos de una regla de categoría. Llegan en dos formas y el
// service acepta las dos porque es la puerta que cruzan los dos caminos: el HTTP ya
// viene normalizado a `[{ productId, allowedVariantId }]` por Zod
// (`modules/catalog/products/products.schema.js`), y los seeds que llaman a `ProductModel` directo
// (`prisma/punto-healthy/combos.js`, `prisma/mesa-dulce/productos.js`) mandan ids
// sueltos. Salida siempre `[{ productId, allowedVariantId }]`.
const normalizeComboMembers = (productIds = []) =>
  productIds.map((item) =>
    typeof item === "object" && item !== null
      ? { productId: item.productId, allowedVariantId: item.allowedVariantId ?? null }
      : { productId: item, allowedVariantId: null }
  );

// Combos: valida las variantes FIJADAS de un lote de reglas (`allowedVariantId`, ver
// schema.prisma). Cada una tiene que existir, ser del tenant, pertenecer al producto
// de SU regla y estar activa. Sin este chequeo la regla quedaría apuntando a algo
// inelegible y el combo sería invendible sin que nadie se entere hasta el checkout.
// `pins` es `[{ productId, allowedVariantId }]`; las que vienen en null se saltean
// (null = cualquier variante, el comportamiento histórico).
const ensureAllowedVariantsValid = async (tenantId, pins) => {
  const ids = [
    ...new Set(pins.filter((p) => p.allowedVariantId != null).map((p) => p.allowedVariantId)),
  ];
  if (!ids.length) return;

  const variants = await prisma.productVariant.findMany({
    where: { id: { in: ids }, tenantId },
    select: { id: true, productId: true, isActive: true },
  });
  const variantMap = new Map(variants.map((v) => [v.id, v]));

  for (const pin of pins) {
    if (pin.allowedVariantId == null) continue;

    const variant = variantMap.get(pin.allowedVariantId);
    if (!variant) {
      throw createError("La variante fijada no existe", "VARIANT_NOT_FOUND", 404);
    }
    if (variant.productId !== pin.productId) {
      const error = createError(
        "La variante fijada no pertenece al producto permitido",
        "COMBO_VARIANT_PRODUCT_MISMATCH",
        400
      );
      error.details = { productId: pin.productId, allowedVariantId: pin.allowedVariantId };
      throw error;
    }
    if (!variant.isActive) {
      const error = createError(
        "La variante fijada está inactiva",
        "COMBO_VARIANT_NOT_ALLOWED",
        400
      );
      error.details = { allowedVariantId: pin.allowedVariantId };
      throw error;
    }
  }
};

// Combos: valida la whitelist antes de persistirla. `comboProductId` es null en
// `create` (el combo todavía no tiene id) — el self-check no aplica ahí.
const ensureComboOptionsValid = async (tenantId, comboOptions, comboProductId = null) => {
  if (!comboOptions.length) return;

  const ids = comboOptions.map((o) => o.allowedProductId);
  if (comboProductId != null && ids.includes(comboProductId)) {
    throw createError(
      "Un combo no puede permitirse a sí mismo",
      "COMBO_PRODUCT_NOT_ALLOWED",
      400
    );
  }

  const products = await prisma.product.findMany({
    where: { id: { in: ids }, tenantId },
    select: { id: true, type: true },
  });
  const productMap = new Map(products.map((p) => [p.id, p]));

  for (const id of ids) {
    const product = productMap.get(id);
    if (!product) {
      throw createError(
        "Uno de los productos permitidos no existe",
        "PRODUCT_NOT_FOUND",
        404
      );
    }
    if (product.type === "COMBO") {
      throw createError(
        "No se permiten combos anidados",
        "COMBO_NESTED_NOT_ALLOWED",
        400
      );
    }
    if (product.type === "SERVICIO") {
      throw createError(
        "Un servicio no puede ser parte de un combo",
        "COMBO_SERVICE_NOT_ALLOWED",
        400
      );
    }
  }

  await ensureAllowedVariantsValid(
    tenantId,
    comboOptions.map((o) => ({
      productId: o.allowedProductId,
      allowedVariantId: o.allowedVariantId ?? null,
    }))
  );
};

// Combos: valida la whitelist de CATEGORÍAS antes de persistirla — que cada categoría
// exista y sea del tenant, y que cada miembro explícito (`productIds`) exista,
// pertenezca a ESA categoría, no sea un combo (sin anidamiento) ni el propio combo
// (`comboProductId` es null en `create`, el self-check no aplica ahí).
const ensureComboCategoryOptionsValid = async (
  tenantId,
  comboCategoryOptions,
  comboProductId = null
) => {
  if (!comboCategoryOptions.length) return;

  const ids = comboCategoryOptions.map((o) => o.categoryId);
  const categories = await prisma.categories.findMany({
    where: { id: { in: ids }, tenantId },
    select: { id: true, type: true },
  });
  const categoryMap = new Map(categories.map((c) => [c.id, c]));

  for (const id of ids) {
    const category = categoryMap.get(id);
    if (!category) {
      throw createError(
        "Una de las categorías permitidas no existe",
        "CATEGORY_NOT_FOUND",
        404
      );
    }
    // La regla elige componentes, y un combo no lleva combos adentro.
    if (category.type !== "PRODUCTO") {
      throw createError(
        "Un combo solo puede armarse con categorías de productos",
        "CATEGORY_TYPE_MISMATCH",
        400
      );
    }
  }

  const membersByOption = comboCategoryOptions.map((o) => normalizeComboMembers(o.productIds));
  const allMembers = membersByOption.flat();
  const memberIds = [...new Set(allMembers.map((m) => m.productId))];
  if (!memberIds.length) return;

  if (comboProductId != null && memberIds.includes(comboProductId)) {
    throw createError(
      "Un combo no puede permitirse a sí mismo",
      "COMBO_PRODUCT_NOT_ALLOWED",
      400
    );
  }

  const members = await prisma.product.findMany({
    where: { id: { in: memberIds }, tenantId },
    select: { id: true, type: true, categoryId: true },
  });
  const memberMap = new Map(members.map((p) => [p.id, p]));

  for (const [index, option] of comboCategoryOptions.entries()) {
    for (const { productId } of membersByOption[index]) {
      const product = memberMap.get(productId);
      if (!product) {
        throw createError(
          "Uno de los productos permitidos no existe",
          "PRODUCT_NOT_FOUND",
          404
        );
      }
      if (product.type === "COMBO") {
        throw createError(
          "No se permiten combos anidados",
          "COMBO_NESTED_NOT_ALLOWED",
          400
        );
      }
      if (product.type === "SERVICIO") {
        throw createError(
          "Un servicio no puede ser parte de un combo",
          "COMBO_SERVICE_NOT_ALLOWED",
          400
        );
      }
      if (product.categoryId !== option.categoryId) {
        throw createError(
          "Uno de los productos permitidos no pertenece a la categoría de su regla",
          "COMBO_MEMBER_CATEGORY_MISMATCH",
          400
        );
      }
    }
  }

  await ensureAllowedVariantsValid(tenantId, allMembers);
};

// Combos: filas de ComboAllowedProduct para los miembros explícitos de cada regla
// de categoría recién persistida. `createdRules` son las ComboAllowedCategory ya
// creadas (con id); min/maxQty de la fila miembro quedan en 0/null porque no se
// usan — la cantidad la gobierna la regla de la categoría.
const buildComboMemberRows = ({ tenantId, comboProductId, comboCategoryOptions, createdRules }) => {
  const ruleIdByCategory = new Map(createdRules.map((rule) => [rule.categoryId, rule.id]));
  return comboCategoryOptions.flatMap((option) =>
    normalizeComboMembers(option.productIds).map(({ productId, allowedVariantId }) => ({
      tenantId,
      comboProductId,
      allowedProductId: productId,
      allowedVariantId,
      comboAllowedCategoryId: ruleIdByCategory.get(option.categoryId),
      minQty: 0,
      maxQty: null,
    }))
  );
};

// Combos: el rango total del combo se DERIVA de la suma de las cantidades por
// categoría ("4 brownies + 2 cookies" => 6 ítems). Si alguna regla no tiene tope
// (`maxQty` null), el combo tampoco lo tiene.
const deriveComboRange = (comboCategoryOptions) => {
  const comboMinItems = comboCategoryOptions.reduce((sum, o) => sum + (o.minQty ?? 0), 0);
  const unbounded = comboCategoryOptions.some((o) => o.maxQty == null);
  const comboMaxItems = unbounded
    ? null
    : comboCategoryOptions.reduce((sum, o) => sum + o.maxQty, 0);
  return { comboMinItems, comboMaxItems };
};

// Punto único por el que pasan las variantes embebidas de create/edit: además del
// sku, valida y normaliza sus `attributes` contra el catálogo del tenant.
const buildVariantsWithSku = async ({ tenantId, productName, variants }) => {
  const reservedSkus = new Set();
  return Promise.all(
    variants.map(async (variant) => ({
      ...variant,
      attributes: await TenantAttributeModel.validateAttributes({
        tenantId,
        attributes: variant.attributes,
      }),
      sku: await generateUniqueVariantSku({ prisma, tenantId, productName, reservedSkus }),
    }))
  );
};

const toVariantCreateData = (tenantId, variant, isDefault = false) => ({
  tenantId,
  attributes: variant.attributes ?? {},
  price: variant.price,
  stock: variant.stock,
  sku: variant.sku,
  img: variant.img ?? null,
  imgPublicId: variant.imgPublicId ?? null,
  isActive: variant.isActive ?? true,
  isDefault,
});

export const ProductModel = {
  async getAll({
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
        const visibleCategory = outsideHiddenCategories(await hiddenCategoryIds(tenantId));
        if (visibleCategory) where.AND = [...(where.AND ?? []), visibleCategory];
      }

      return prisma.product.findMany({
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
    });
  },

  /**
   * Productos destacados por ÁNGULO de marketing (BEST_SELLER, NEW_ARRIVAL, ...).
   * Reusa `ANGLE_PREDICATES` (fuente única compartida con Sugerencias): enriquece el
   * catálogo activo con las unidades vendidas en COMPLETED dentro de la ventana, filtra
   * con el predicado del ángulo y ordena con el sentido de ese ángulo. Devuelve productos
   * completos (con variants) para que el storefront renderice las cartas. Sin cache:
   * depende de ventas, refleja al toque. El precio/stock se resuelven server-side.
   */
  async getByAngle({ tenantId, angle, limit = 4 }) {
    const predicate = ANGLE_PREDICATES[angle];
    if (!predicate) {
      throw createError("Ángulo inválido", "INVALID_ANGLE", 400);
    }

    const now = new Date();
    const windowStart = startOfDay(addDays(now, -(WINDOW_DAYS - 1)));

    const visibleCategory = outsideHiddenCategories(await hiddenCategoryIds(tenantId));

    const [products, completedOrders] = await Promise.all([
      prisma.product.findMany({
        where: { tenantId, isActive: true, ...visibleCategory },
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

    return products
      .map((product) => ({ ...product, units: unitsByProduct.get(product.id) ?? 0 }))
      .filter((product) => predicate(product, now))
      .sort(sorter)
      .slice(0, limit)
      .map(({ units, ...product }) => product);
  },

  /**
   * Opciones de filtro del storefront: por cada atributo del catálogo del tenant,
   * los valores distintos en uso por las variantes activas. Devuelve también
   * label/type para que el front arme los filtros sin otra llamada. La agregación
   * es en JS (los valores viven en el JSON `attributes`, no hay `distinct` posible;
   * el volumen por tenant es chico y además va cacheado).
   */
  async getVariantOptions({ tenantId }) {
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
          select: { attributes: true },
        }),
      ]);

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
          values: [...valuesByKey.get(attribute.key)].sort((a, b) =>
            a.localeCompare(b)
          ),
        })),
      };
    });
  },

  /**
   * Agregados del catálogo para las stat cards del header de Productos. El stock de
   * PRODUCTO siempre vive en sus `ProductVariant` (nunca en columnas de Product);
   * COMBO y SERVICIO no tienen stock propio (se excluyen de bajo/sin stock, pero
   * cuentan en total/activos).
   */
  async getStats({ tenantId, lowStockThreshold = 5 }) {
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
  },

  /**
   * `onlyAvailable` es la lectura de la tienda: un producto desactivado, o de una
   * categoría que la tienda no muestra, no existe. El panel lo sigue viendo.
   */
  async getById({ tenantId, id, onlyAvailable = false }) {
    const product = await ProductModel.getDetail({ tenantId, id });

    if (onlyAvailable) {
      const hidden = await hiddenCategoryIds(tenantId);
      if (!product.isActive || isInHiddenCategory(product, hidden)) {
        throw createError("Producto no encontrado", "PRODUCT_NOT_FOUND", 404);
      }
    }

    return product;
  },

  async getDetail({ tenantId, id }) {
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

      const { discountLinks, ...rest } = product;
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
  },

  async getByIdForManagement({ tenantId, id }) {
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

    return product;
  },

  async create({
    tenantId,
    name,
    description,
    categoryId,
    price,
    stock,
    saleUnit,
    img,
    imgPublicId,
    isActive,
    type,
    variants = [],
    comboMinItems,
    comboMaxItems,
    comboOptions = [],
    comboCategoryOptions = [],
    serviceRecipient,
    serviceRecipientLabel,
  }) {
    await ensureCategoryFitsProduct(tenantId, categoryId, type);

    let variantsWithSku = [];

    if (usesVariants(type)) {
      // `variants` puede venir vacío: alta en 2 pasos (el admin agrega la variante
      // principal después vía /variants/:productId), o traer `price`/`stock` sueltos
      // como atajo de alta en 1 paso (mutuamente excluyente con `variants[]`, ya
      // validado en el schema). Si vienen, la primera queda marcada `isDefault`.
      //
      // SERVICIO: mismo camino, sin stock — sus variantes lo guardan en 0 (la columna
      // es NOT NULL) y nadie lo lee, ver `resolveProductStock`.
      const effectiveVariants = (
        variants.length > 0 ? variants : price !== undefined ? [{ price, stock }] : []
      ).map((variant) => (type === "SERVICIO" ? { ...variant, stock: 0 } : variant));
      if (effectiveVariants.length > 0) {
        variantsWithSku = await buildVariantsWithSku({
          tenantId,
          productName: name,
          variants: effectiveVariants,
        });
      }
    } else if (type === "COMBO") {
      if (variants.length > 0) {
        throw createError("Un combo no admite variantes", "VARIANTS_NOT_ALLOWED", 400);
      }
      if (price === undefined) {
        throw createError(
          "El precio es requerido para un combo",
          "PRICE_REQUIRED",
          400
        );
      }
      if (comboCategoryOptions.length > 0) {
        // El rango total se deriva de la suma por categoría; si el cliente mandó
        // min/max explícitos se ignoran (fuente única: las reglas de categoría).
        ({ comboMinItems, comboMaxItems } = deriveComboRange(comboCategoryOptions));
      } else if (comboMinItems == null || comboMaxItems == null) {
        // Camino legacy: whitelist solo por producto suelto exige rango explícito.
        throw createError(
          "comboMinItems y comboMaxItems son requeridos para un combo",
          "COMBO_RANGE_REQUIRED",
          400
        );
      }
      await ensureComboOptionsValid(tenantId, comboOptions);
      await ensureComboCategoryOptionsValid(tenantId, comboCategoryOptions);
    }

    const data = {
      tenantId,
      name,
      description: description ?? null,
      categoryId: categoryId ?? null,
      // Exclusivo de COMBO — para PRODUCTO el precio vive en cada variante.
      price: type === "COMBO" ? price : null,
      img: img ?? null,
      imgPublicId: imgPublicId ?? null,
      isActive: isActive ?? true,
      type,
      // Un combo se vende de a uno: su precio es fijo POR COMBO, no por kilo de combo.
      // El Zod ya rechaza mandarlo; esto es el piso y el CHECK de la base es la red. Un
      // servicio tampoco: lo que se vende es un turno.
      saleUnit: type === "PRODUCTO" ? saleUnit ?? DEFAULT_SALE_UNIT : DEFAULT_SALE_UNIT,
      isCombo: type === "COMBO",
      comboMinItems: type === "COMBO" ? comboMinItems ?? null : null,
      comboMaxItems: type === "COMBO" ? comboMaxItems ?? null : null,
      // Exclusivos de SERVICIO. Sin `serviceRecipient` explícito el servicio es
      // DIRECTO: no le pide al cliente nada que el local no haya decidido pedir.
      serviceRecipient: type === "SERVICIO" ? serviceRecipient ?? "DIRECTO" : null,
      serviceRecipientLabel: type === "SERVICIO" ? serviceRecipientLabel ?? null : null,
    };

    // Transacción porque los miembros explícitos de cada regla de categoría
    // necesitan el `id` de su ComboAllowedCategory recién creada (no se pueden
    // anidar en el mismo `create`).
    const result = await prisma.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          ...data,
          variants:
            variantsWithSku.length > 0
              ? {
                  create: variantsWithSku.map((variant, index) =>
                    toVariantCreateData(tenantId, variant, index === 0)
                  ),
                }
              : undefined,
          comboOptions:
            type === "COMBO" && comboOptions.length
              ? {
                  create: comboOptions.map((option) => ({
                    tenantId,
                    allowedProductId: option.allowedProductId,
                    allowedVariantId: option.allowedVariantId ?? null,
                    minQty: option.minQty ?? 0,
                    maxQty: option.maxQty ?? null,
                  })),
                }
              : undefined,
          comboCategoryOptions:
            type === "COMBO" && comboCategoryOptions.length
              ? {
                  create: comboCategoryOptions.map((option) => ({
                    tenantId,
                    categoryId: option.categoryId,
                    minQty: option.minQty ?? 0,
                    maxQty: option.maxQty ?? null,
                  })),
                }
              : undefined,
        },
        include: {
          variants: {
            orderBy: { id: "asc" },
          },
          comboOptions: true,
          comboCategoryOptions: true,
        },
      });

      const memberRows = buildComboMemberRows({
        tenantId,
        comboProductId: created.id,
        comboCategoryOptions,
        createdRules: created.comboCategoryOptions,
      });
      if (memberRows.length) {
        await tx.comboAllowedProduct.createMany({ data: memberRows });
        return tx.product.findFirst({
          where: { id: created.id, tenantId },
          include: {
            variants: { orderBy: { id: "asc" } },
            comboOptions: true,
            comboCategoryOptions: true,
          },
        });
      }

      return created;
    });

    await invalidateProductsCache(tenantId);
    return result;
  },

  async edit(
    { tenantId, id },
    {
      name,
      description,
      categoryId,
      price,
      saleUnit,
      img,
      imgPublicId,
      isActive,
      type,
      variants,
      comboMinItems,
      comboMaxItems,
      comboOptions,
      comboCategoryOptions,
      serviceRecipient,
      serviceRecipientLabel,
    }
  ) {
    const existing = await this.getByIdForManagement({ tenantId, id });

    const currentType = existing.type;
    const targetType = type ?? currentType;
    const isTypeChange = type !== undefined && type !== currentType;

    // Con cambio de tipo, la categoría que ya tenía también tiene que servirle.
    if (categoryId !== undefined || isTypeChange) {
      await ensureCategoryFitsProduct(
        tenantId,
        categoryId !== undefined ? categoryId : existing.categoryId,
        targetType
      );
    }

    // El schema solo puede rechazar estos campos cuando `type` viene en el body; el
    // tipo actual lo conoce recién el service.
    if (
      targetType !== "SERVICIO" &&
      (serviceRecipient != null || serviceRecipientLabel != null)
    ) {
      throw createError(
        "serviceRecipient y serviceRecipientLabel solo aplican a servicios",
        "SERVICE_FIELDS_NOT_ALLOWED",
        400
      );
    }

    if (targetType === "COMBO" && comboOptions !== undefined) {
      await ensureComboOptionsValid(tenantId, comboOptions, id);
    }
    if (targetType === "COMBO" && comboCategoryOptions !== undefined) {
      await ensureComboCategoryOptionsValid(tenantId, comboCategoryOptions, id);
      if (comboCategoryOptions.length > 0) {
        // Fuente única del rango total: las reglas de categoría (ver create()).
        ({ comboMinItems, comboMaxItems } = deriveComboRange(comboCategoryOptions));
      }
    }

    // Transición PRODUCTO/SERVICIO -> COMBO: desactiva (nunca borra) lo que deja de
    // aplicar — por integridad de OrderItem históricos que puedan referenciarlo.
    // `isDefault` se preserva (no se limpia) para poder reactivar la misma variante si
    // el producto vuelve a tener variantes más adelante (ver más abajo).
    //
    // PRODUCTO <-> SERVICIO no toca las variantes: las dos formas se pricean igual. El
    // stock que tuviera un producto queda guardado sin uso mientras sea servicio, y un
    // servicio que pasa a producto arranca con el 0 de sus variantes — hay que cargarlo.
    if (isTypeChange) {
      if (usesVariants(currentType) && !usesVariants(targetType)) {
        await prisma.productVariant.updateMany({
          where: { productId: id, isActive: true },
          data: { isActive: false },
        });
      }
      if (currentType === "COMBO" && targetType !== "COMBO") {
        await prisma.comboAllowedProduct.updateMany({
          where: { comboProductId: id, isActive: true },
          data: { isActive: false },
        });
        await prisma.comboAllowedCategory.updateMany({
          where: { comboProductId: id, isActive: true },
          data: { isActive: false },
        });
      }
    }

    if (targetType === "COMBO") {
      const willHavePrice = price !== undefined || (!isTypeChange && existing.price != null);
      if (!willHavePrice) {
        throw createError(
          "El precio es requerido para un combo",
          "PRICE_REQUIRED",
          400
        );
      }
    }

    let newVariants;
    // Al volver a PRODUCTO/SERVICIO desde COMBO reactivamos la que era default (si
    // había alguna) en vez de exigir variantes nuevas — un combo sin componentes
    // propios vuelve al mismo estado transitorio "sin variante todavía" que un alta.
    if (currentType === "COMBO" && usesVariants(targetType) && isTypeChange) {
      const previousDefault = existing.variants.find((v) => v.isDefault);
      if (previousDefault) {
        await prisma.productVariant.update({
          where: { id: previousDefault.id },
          data: { isActive: true },
        });
      }
    }

    if (usesVariants(targetType) && Array.isArray(variants) && variants.length > 0) {
      if (targetType === "PRODUCTO" && variants.some((variant) => variant.stock === undefined)) {
        throw createError("El stock es requerido", "STOCK_REQUIRED", 400);
      }
      newVariants = await buildVariantsWithSku({
        tenantId,
        productName: existing.name,
        variants: variants.map((variant) =>
          targetType === "SERVICIO" ? { ...variant, stock: 0 } : variant
        ),
      });
    }

    const data = {
      name,
      description,
      categoryId,
      price: targetType === "COMBO" ? price : isTypeChange ? null : undefined,
      // Espejo del ternario de `price`, con UNIT donde aquel pone null: la columna es
      // NOT NULL, así que "volver al default" acá es UNIT, no ausencia. Al pasar a COMBO
      // se resetea (un producto que se vendía por kilo y se convierte en combo deja de
      // venderse por kilo); si ya era COMBO, `undefined` = no tocar, que es lo que
      // ignora el request que entre por el costado del Zod.
      saleUnit: targetType === "PRODUCTO" ? saleUnit : isTypeChange ? DEFAULT_SALE_UNIT : undefined,
      img,
      imgPublicId,
      isActive,
      type,
      isCombo: type !== undefined ? targetType === "COMBO" : undefined,
      comboMinItems:
        targetType === "COMBO" ? comboMinItems : isTypeChange ? null : undefined,
      comboMaxItems:
        targetType === "COMBO" ? comboMaxItems : isTypeChange ? null : undefined,
      // Al volverse servicio sin decir para quién, queda DIRECTO (mismo default que
      // el alta); al dejar de serlo se limpian.
      serviceRecipient:
        targetType === "SERVICIO"
          ? serviceRecipient ?? (isTypeChange ? "DIRECTO" : undefined)
          : isTypeChange
            ? null
            : undefined,
      serviceRecipientLabel:
        targetType === "SERVICIO" ? serviceRecipientLabel : isTypeChange ? null : undefined,
    };

    const updateData = Object.fromEntries(
      Object.entries(data).filter(([, value]) => value !== undefined)
    );

    if (newVariants) {
      // Si el producto no tenía NINGUNA variante marcada default todavía (alta en 2
      // pasos, o un combo que nunca fue PRODUCTO), la primera que se agrega ahora lo
      // es. Se chequea contra `existing` (estado ANTES de esta edición) para no
      // pisar una default reactivada más arriba (transición COMBO -> PRODUCTO).
      const hasDefault = existing.variants.some((v) => v.isDefault);
      updateData.variants = {
        create: newVariants.map((variant, index) =>
          toVariantCreateData(tenantId, variant, !hasDefault && index === 0)
        ),
      };
    }

    // `comboOptions`/`comboCategoryOptions` reemplazan la whitelist completa (no hay
    // merge incremental en v1): borran las reglas actuales y crean las nuevas en una
    // transacción. Cada whitelist se toca solo si vino en el request (independientes
    // entre sí): `comboOptions` maneja SOLO las filas standalone (comboAllowedCategoryId
    // null) y `comboCategoryOptions` las reglas de categoría + sus miembros (que caen
    // por cascade al borrar la regla). Si vinieron las dos se aplican atómicamente.
    if (comboOptions !== undefined || comboCategoryOptions !== undefined) {
      await prisma.$transaction(async (tx) => {
        if (comboOptions !== undefined) {
          await tx.comboAllowedProduct.deleteMany({
            where: { comboProductId: id, comboAllowedCategoryId: null },
          });
          if (comboOptions.length) {
            await tx.comboAllowedProduct.createMany({
              data: comboOptions.map((option) => ({
                tenantId,
                comboProductId: id,
                allowedProductId: option.allowedProductId,
                allowedVariantId: option.allowedVariantId ?? null,
                minQty: option.minQty ?? 0,
                maxQty: option.maxQty ?? null,
              })),
            });
          }
        }
        if (comboCategoryOptions !== undefined) {
          // El deleteMany cascadea los miembros (FK ON DELETE CASCADE).
          await tx.comboAllowedCategory.deleteMany({ where: { comboProductId: id } });
          if (comboCategoryOptions.length) {
            const createdRules = await Promise.all(
              comboCategoryOptions.map((option) =>
                tx.comboAllowedCategory.create({
                  data: {
                    tenantId,
                    comboProductId: id,
                    categoryId: option.categoryId,
                    minQty: option.minQty ?? 0,
                    maxQty: option.maxQty ?? null,
                  },
                })
              )
            );
            const memberRows = buildComboMemberRows({
              tenantId,
              comboProductId: id,
              comboCategoryOptions,
              createdRules,
            });
            if (memberRows.length) {
              // Si algún miembro tenía una regla standalone legacy (FK null), la fila
              // miembro la reemplaza — sin esto chocaría el @@unique(combo, producto).
              await tx.comboAllowedProduct.deleteMany({
                where: {
                  comboProductId: id,
                  allowedProductId: { in: memberRows.map((row) => row.allowedProductId) },
                },
              });
              await tx.comboAllowedProduct.createMany({ data: memberRows });
            }
          }
        }
      });
    }

    const result = await prisma.product.update({
      where: { id },
      data: updateData,
      include: {
        variants: {
          where: { isActive: true },
          orderBy: { id: "asc" },
        },
        comboOptions: true,
        comboCategoryOptions: true,
      },
    });

    await invalidateProductsCache(tenantId);
    return result;
  },

  async getComboOptions({ tenantId, id }) {
    const key = `${tenantNs(tenantId)}:prod:combo:${id}`;

    return wrap(key, PRODUCT_DETAIL_TTL, async () => {
      const product = await prisma.product.findFirst({
        where: { id, tenantId },
        select: { id: true, type: true, comboMinItems: true, comboMaxItems: true },
      });

      if (!product) {
        throw createError("Producto no encontrado", "PRODUCT_NOT_FOUND", 404);
      }
      if (product.type !== "COMBO") {
        throw createError("El producto no es un combo", "PRODUCT_NOT_COMBO", 400);
      }

      const [options, categoryOptions] = await Promise.all([
        prisma.comboAllowedProduct.findMany({
          where: { comboProductId: id, tenantId, isActive: true },
          include: {
            allowedProduct: {
              include: {
                variants: { where: { isActive: true }, orderBy: { id: "asc" } },
              },
            },
          },
        }),
        prisma.comboAllowedCategory.findMany({
          where: { comboProductId: id, tenantId, isActive: true },
          include: { category: { select: { id: true, name: true } } },
        }),
      ]);

      // `allowedVariantId` no-null = la regla fija una presentación puntual. Se recorta
      // `variants[]` a esa: el panel del combo no tiene que ofrecer lo que
      // `validateComboSelection` va a rechazar con COMBO_VARIANT_NOT_ALLOWED. Se
      // devuelve además el id para que el front sepa que no hay nada que elegir y no
      // pinte un selector de una sola opción.
      const toAllowedProduct = (product, minQty, maxQty, allowedVariantId = null) => ({
        productId: product.id,
        name: product.name,
        img: product.img,
        type: product.type,
        // El combo es siempre UNIT, pero sus COMPONENTES no: el panel los lista con
        // precio, y "18000" no dice lo mismo si ese componente se vende por kilo.
        saleUnit: product.saleUnit,
        saleUnitLabel: product.saleUnitLabel,
        saleUnitStep: product.saleUnitStep,
        minQty,
        maxQty,
        allowedVariantId,
        variants: product.variants
          .filter((variant) => allowedVariantId == null || variant.id === allowedVariantId)
          .map((variant) => ({
            id: variant.id,
            attributes: variant.attributes,
            price: variant.price,
            stock: variant.stock,
          })),
      });

      // Las filas de comboAllowedProduct tienen dos sabores (ver schema.prisma):
      // standalone (FK null, whitelist legacy per-producto) van a `allowedProducts`;
      // las ligadas a una regla de categoría son sus MIEMBROS explícitos.
      const standaloneOptions = options.filter((option) => option.comboAllowedCategoryId == null);
      const membersByRuleId = new Map();
      for (const option of options) {
        if (option.comboAllowedCategoryId == null) continue;
        const list = membersByRuleId.get(option.comboAllowedCategoryId) ?? [];
        list.push(option);
        membersByRuleId.set(option.comboAllowedCategoryId, list);
      }

      const standaloneProductIds = new Set(
        standaloneOptions.map((option) => option.allowedProductId)
      );

      // Cada regla de categoría expande a sus miembros explícitos si los tiene; si
      // no, a TODOS sus productos activos (siempre PRODUCTO, nunca COMBO ni el propio
      // combo), salteando los standalone (esos ya aparecen en `allowedProducts` con
      // su propia regla, más específica — ver modules/catalog/combos/combos.service.js). minQty/maxQty son
      // el TOTAL DEL GRUPO: la suma elegida de la categoría debe caer en ese rango.
      const allowedCategories = await Promise.all(
        categoryOptions
          .filter((option) => option.category != null)
          .map(async (option) => {
            const members = membersByRuleId.get(option.id) ?? [];
            const memberProducts = members
              .filter((member) => member.allowedProduct.isActive)
              .map((member) => member.allowedProduct);
            // Solo los miembros explícitos pueden fijar variante (una regla sin
            // miembros abarca la categoría entera, productos futuros incluidos).
            const pinnedByProductId = new Map(
              members.map((member) => [member.allowedProductId, member.allowedVariantId ?? null])
            );

            const categoryProducts = members.length
              ? memberProducts
              : await prisma.product.findMany({
                  where: {
                    tenantId,
                    categoryId: option.categoryId,
                    isActive: true,
                    type: "PRODUCTO",
                    id: { notIn: [id, ...standaloneProductIds] },
                  },
                  include: { variants: { where: { isActive: true }, orderBy: { id: "asc" } } },
                });

            return {
              categoryId: option.categoryId,
              categoryName: option.category.name,
              minQty: option.minQty,
              maxQty: option.maxQty,
              // Vacío = sin miembros explícitos (toda la categoría, incluye productos
              // futuros). El admin lo usa para precargar el picker.
              memberProductIds: members.map((member) => member.allowedProductId),
              products: categoryProducts.map((product) =>
                toAllowedProduct(
                  product,
                  option.minQty,
                  option.maxQty,
                  pinnedByProductId.get(product.id) ?? null
                )
              ),
            };
          })
      );

      return {
        comboMinItems: product.comboMinItems,
        comboMaxItems: product.comboMaxItems,
        allowedProducts: standaloneOptions
          .filter((option) => option.allowedProduct.isActive)
          .map((option) =>
            toAllowedProduct(
              option.allowedProduct,
              option.minQty,
              option.maxQty,
              option.allowedVariantId ?? null
            )
          ),
        allowedCategories,
      };
    });
  },

  async assignCategory({ tenantId, id, categoryId }) {
    const existing = await this.getByIdForManagement({ tenantId, id });
    await ensureCategoryFitsProduct(tenantId, categoryId, existing.type);

    const result = await prisma.product.update({
      where: { id },
      data: { categoryId },
      include: {
        variants: {
          where: { isActive: true },
          orderBy: { id: "asc" },
        },
      },
    });

    await invalidateProductsCache(tenantId);
    return result;
  },

  async delete({ tenantId, id }) {
    await this.getByIdForManagement({ tenantId, id });

    const orderItemsCount = await prisma.orderItem.count({
      where: { productId: id },
    });
    if (orderItemsCount > 0) {
      throw createError(
        "No se puede eliminar un producto con pedidos asociados. Desactivalo en su lugar.",
        "PRODUCT_HAS_ORDERS",
        409
      );
    }

    // Los assets de Cloudinary de las sugerencias no viajan en la cascada de la
    // DB (ver ContentSuggestion/SuggestionImage en schema.prisma) — hay que
    // limpiarlos a mano, best-effort, antes de borrar el producto.
    const suggestionImages = await prisma.suggestionImage.findMany({
      where: { suggestion: { productId: id } },
      select: { imagePublicId: true },
    });
    await Promise.allSettled(
      suggestionImages.map((image) =>
        deleteCloudinaryImage(image.imagePublicId, { tenantId })
      )
    );

    const result = await prisma.product.delete({
      where: { id },
    });

    await invalidateProductsCache(tenantId);
    return result;
  },
};
