import prisma from "../../../../shared/infra/prisma.js";
import { createError } from "../../../../shared/utils/error.js";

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
export const ensureAllowedVariantsValid = async (tenantId, pins) => {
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
export const ensureComboOptionsValid = async (tenantId, comboOptions, comboProductId = null) => {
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
export const ensureComboCategoryOptionsValid = async (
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
export const buildComboMemberRows = ({ tenantId, comboProductId, comboCategoryOptions, createdRules }) => {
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
export const deriveComboRange = (comboCategoryOptions) => {
  const comboMinItems = comboCategoryOptions.reduce((sum, o) => sum + (o.minQty ?? 0), 0);
  const unbounded = comboCategoryOptions.some((o) => o.maxQty == null);
  const comboMaxItems = unbounded
    ? null
    : comboCategoryOptions.reduce((sum, o) => sum + o.maxQty, 0);
  return { comboMinItems, comboMaxItems };
};
