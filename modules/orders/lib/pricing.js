/**
 * Pricing SERVER-SIDE de las líneas de una orden y su inserción en la DB.
 *
 * Es el único lugar donde se decide cuánto sale cada cosa: por `items` viajan qué
 * y cuántos, nunca a cuánto. Lo comparten el checkout de la tienda, la venta de
 * mostrador, el borrador del bot y la revisión admin.
 */
import { createError } from "../../../shared/utils/error.js";
import {
  getProductPrice,
  lineSubtotal,
  resolveProductStock,
  resolveVariantForProduct,
  roundMoney,
} from "../../../shared/domain/price.js";
import { validateComboSelection } from "../../catalog/combos/combos.service.js";
import { hiddenCategoryIds, isInHiddenCategory } from "../../catalog/categories/categories.service.js";
import { assertValidQuantity, roundQuantity } from "../../../shared/domain/sale-unit.js";
import { resolveServiceBooking } from "../../../shared/domain/service-booking.js";
import {
  getDiscountTiersByProduct,
  pickDiscountTier,
  applyDiscountTier,
} from "../../catalog/discounts/discounts.service.js";

/**
 * Valida una lista de items `{ productId, variantId?, quantity, note?, comboSelection?,
 * service? }` contra el catálogo del tenant y resuelve el precio SERVER-SIDE. Devuelve los items con
 * precio y el total. Compartido por la creación desde carrito, la creación borrador del
 * bot y la revisión admin (no se duplica la validación ni el pricing). Corre dentro de
 * una transacción.
 *
 * `variantId` es opcional: si no viene, se resuelve la variante principal
 * (`isDefault`) del producto. Si el producto es COMBO, el item DEBE traer `comboSelection` (la
 * selección de UNA unidad de combo, `[{ productId, variantId?, quantity }]`) — se valida
 * contra la whitelist (`modules/catalog/combos/combos.service.js`) y se multiplica por `item.quantity`
 * (cantidad de combos comprados) para obtener `comboChildren`, que el caller inserta
 * como `OrderItem` hijos con `price: 0` (el cobro ya está en el padre, que cobra el
 * precio fijo del combo). Ver docs/servicios/dominio/Combos.md.
 *
 * Si el producto es SERVICIO, el item DEBE traer `service` (el turno: día, hora y
 * para quién) — lo valida `resolveServiceBooking` contra el producto y viaja en las
 * columnas `serviceX` de la línea. Un servicio no tiene stock que validar. Ver
 * docs/servicios/dominio/Servicios.md.
 *
 * @param {object}  tx                 cliente de transacción de Prisma
 * @param {number}  tenantId
 * @param {Array}   items              `[{ productId, variantId?, quantity, note?, comboSelection?, service? }]`
 *   Con `purchased` (`{ price, originalPrice, quantity }`, la línea ya comprada que se
 *   está corrigiendo) vale el precio de la compra y no el del catálogo.
 * @param {object}  [opts]
 * @param {boolean} [opts.checkStock]  si valida stock (carrito sí; bot a-pedido no)
 * @param {boolean} [opts.rejectPastServices] rechaza turnos vencidos: el checkout de
 *   la tienda sí (un carrito puede quedar abierto días), el mostrador y la revisión no
 * @returns {Promise<{ pricedItems: Array, total: number }>}
 */
export async function priceItems(
  tx,
  tenantId,
  items,
  { checkStock = true, rejectPastServices = false } = {}
) {
  const productIds = items.map((i) => i.productId);
  const products = await tx.product.findMany({
    where: { id: { in: productIds }, tenantId },
    include: { variants: true },
  });
  const productMap = new Map(products.map((p) => [p.id, p]));

  // Cantidad total por producto (sumando TODAS sus variantes), para resolver el
  // escalón de descuento que corresponde — ver modules/catalog/discounts/discounts.service.js. Excluye COMBO (precio
  // fijo, no aplica). Se resuelve UNA vez para todo `items`, no por línea, así 2
  // líneas del mismo producto con distinta variante caen en el mismo balde.
  const qtyByProduct = new Map();
  const purchasedQtyByProduct = new Map();
  for (const item of items) {
    const product = productMap.get(item.productId);
    if (product?.type !== "PRODUCTO") continue;
    qtyByProduct.set(item.productId, (qtyByProduct.get(item.productId) ?? 0) + item.quantity);
    purchasedQtyByProduct.set(
      item.productId,
      (purchasedQtyByProduct.get(item.productId) ?? 0) + (item.purchased?.quantity ?? 0)
    );
  }
  const discountTiersByProduct = qtyByProduct.size
    ? await getDiscountTiersByProduct(tx, tenantId, [...qtyByProduct.keys()])
    : new Map();

  // Vale también para el mostrador: una categoría apagada no se vende.
  const hiddenIds = await hiddenCategoryIds(tenantId, tx);

  const pricedItems = [];
  for (const item of items) {
    const product = productMap.get(item.productId);

    if (!product) {
      throw createError("Producto no encontrado", "PRODUCT_NOT_FOUND", 404);
    }

    if (!product.isActive || isInHiddenCategory(product, hiddenIds)) {
      const error = createError(
        "Producto no disponible",
        "PRODUCT_NOT_AVAILABLE",
        400
      );
      error.details = { product: product.name };
      throw error;
    }

    let variant = null;
    if (product.type !== "COMBO") {
      variant = resolveVariantForProduct(product, item.variantId);
      if (!variant) {
        throw createError("Variante no encontrada", "VARIANT_NOT_FOUND", 404);
      }
      if (!variant.isActive) {
        const error = createError(
          "Variante no disponible",
          "VARIANT_NOT_AVAILABLE",
          400
        );
        error.details = { variant: variant.id };
        throw error;
      }
    }

    // Una remera no se vende de a 2,5. Va acá y no en el Zod porque la regla depende de
    // la unidad de venta del producto, que recién se conoce con el producto cargado.
    assertValidQuantity(item.quantity, product, createError);

    // Los combos no tienen stock propio: el chequeo de stock corre sobre los
    // componentes elegidos, más abajo (validateComboSelection). Los servicios no
    // tienen stock en absoluto (`resolveProductStock` → null).
    const stock = product.type === "COMBO" ? null : resolveProductStock(product, variant);
    if (checkStock && stock != null) {
      if (item.quantity > stock) {
        const error = createError(
          "Stock insuficiente",
          "INSUFFICIENT_STOCK",
          409
        );
        error.details = {
          productId: product.id,
          variant: variant?.id ?? null,
          solicitado: item.quantity,
          disponible: stock,
        };
        throw error;
      }
    }

    const price = item.purchased?.originalPrice ?? getProductPrice(variant, product);
    if (price == null) {
      const error = createError(
        "Producto o variante sin precio",
        "PRODUCT_NO_PRICE",
        400
      );
      error.details = { productId: product.id };
      throw error;
    }

    let finalPrice = Number(price);
    let tier = null;
    if (product.type === "PRODUCTO") {
      const tiers = discountTiersByProduct.get(item.productId);
      tier = tiers ? pickDiscountTier(tiers, qtyByProduct.get(item.productId)) : null;
      if (tier) finalPrice = applyDiscountTier(finalPrice, tier);
    }
    if (item.purchased) {
      finalPrice = purchasedUnitPrice(item.purchased, {
        recalculated: finalPrice,
        before: purchasedQtyByProduct.get(item.productId),
        now: qtyByProduct.get(item.productId),
      });
    }

    let comboChildren;
    if (product.type === "COMBO") {
      const perCombo = await validateComboSelection({
        tx,
        tenantId,
        comboProduct: product,
        selection: item.comboSelection,
        checkStock,
        comboQty: item.quantity,
      });
      comboChildren = perCombo.map((child) => ({
        productId: child.productId,
        variantId: child.variantId,
        quantity: child.quantity * item.quantity,
      }));
    }

    const booking = resolveServiceBooking(product, item.service, {
      rejectPast: rejectPastServices,
    });

    pricedItems.push({
      productId: item.productId,
      variantId: variant?.id ?? null,
      quantity: item.quantity,
      price: finalPrice,
      originalPrice: Number(price),
      discountTier: tier
        ? { minQty: tier.minQty, discountPercentage: tier.discountPercentage }
        : null,
      note: item.note ?? null,
      comboChildren,
      ...booking,
    });
  }

  if (checkStock) {
    await assertStockForWholeOrder(tx, tenantId, pricedItems, productMap);
  }

  // Redondeo por paso, igual que el arqueo de caja (modules/_frozen/cash-register/math.js):
  // cada línea se cierra a dos decimales antes de entrar al acumulador, y el acumulador
  // se cierra en cada vuelta. Este es EL lugar donde se decide cuánto sale una orden.
  const total = pricedItems.reduce(
    (sum, it) => roundMoney(sum + lineSubtotal(it.price, it.quantity)),
    0
  );
  return { pricedItems, total };
}

/**
 * Precio por unidad de una línea ya comprada, según cómo cambió la cantidad de ese
 * producto en toda la orden. Los escalones son los actuales, así que solo se miran si la
 * cantidad cambió, y llevar más nunca encarece la unidad.
 */
function purchasedUnitPrice({ price, originalPrice }, { recalculated, before, now }) {
  if (originalPrice == null || now === before) return price;
  return now > before ? Math.min(price, recalculated) : recalculated;
}

/**
 * Cada línea ya validó su stock sola. Esto cubre la misma variante pedida en más de
 * una línea: suelta y dentro de un combo, o en dos combos distintos. Sin esto, 3
 * cookies sueltas más un combo de 2 pasaban con 4 en stock.
 */
async function assertStockForWholeOrder(tx, tenantId, pricedItems, productMap) {
  const needed = new Map();
  const lineCount = new Map();
  const add = (variantId, quantity) => {
    if (variantId == null) return;
    needed.set(variantId, roundQuantity((needed.get(variantId) ?? 0) + quantity));
    lineCount.set(variantId, (lineCount.get(variantId) ?? 0) + 1);
  };

  for (const item of pricedItems) {
    if (productMap.get(item.productId)?.type === "PRODUCTO") add(item.variantId, item.quantity);
    for (const child of item.comboChildren ?? []) add(child.variantId, child.quantity);
  }

  const shared = [...lineCount].filter(([, count]) => count > 1).map(([id]) => id);
  if (shared.length === 0) return;

  const variants = await tx.productVariant.findMany({
    where: { id: { in: shared }, tenantId },
    select: { id: true, productId: true, stock: true },
  });

  for (const variant of variants) {
    const requested = needed.get(variant.id);
    if (requested > variant.stock) {
      const error = createError("Stock insuficiente", "INSUFFICIENT_STOCK", 409);
      error.details = {
        productId: variant.productId,
        variant: variant.id,
        solicitado: requested,
        disponible: variant.stock,
      };
      throw error;
    }
  }
}

/**
 * Inserta las filas de `OrderItem` para una orden ya creada: primero las
 * "padre" (líneas normales + una por combo comprado), y si alguna trae
 * `comboChildren` (ver `priceItems`), sus hijos con `parentItemId`. Se hace en
 * dos pasos porque los hijos necesitan el `id` autogenerado del padre.
 */
export async function insertOrderItems(tx, orderId, pricedItems) {
  await tx.orderItem.createMany({
    data: pricedItems.map(
      ({
        productId,
        variantId,
        quantity,
        price,
        originalPrice,
        note,
        serviceDate,
        serviceTime,
        serviceRecipientName,
      }) => ({
        orderId,
        productId,
        variantId,
        quantity,
        price,
        originalPrice,
        note,
        serviceDate,
        serviceTime,
        serviceRecipientName,
      })
    ),
  });

  // Autoincrement + misma transacción: el orden de inserción coincide con el
  // orden ascendente de `id` para las filas recién creadas de esta orden.
  const createdItems = await tx.orderItem.findMany({
    where: { orderId },
    orderBy: { id: "asc" },
  });

  const childrenData = [];
  createdItems.forEach((created, index) => {
    for (const child of pricedItems[index].comboChildren ?? []) {
      childrenData.push({
        orderId,
        productId: child.productId,
        variantId: child.variantId,
        quantity: child.quantity,
        price: 0,
        parentItemId: created.id,
      });
    }
  });

  if (childrenData.length) {
    await tx.orderItem.createMany({ data: childrenData });
  }
}
