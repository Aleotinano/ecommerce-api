import { prepTimeOf, resolvePrepTime } from "../../../shared/domain/prep-time.js";

/**
 * El tiempo de producción de unas líneas ya priceadas por `priceItems`. Lo comparten el
 * carrito (lo que se muestra antes de confirmar) y el checkout (lo que se guarda).
 *
 * @param {object} db prisma o la transacción en curso
 * @param {{ prepTimeValue, prepTimeUnit }|null} config el general del comercio
 */
export async function loadPrepTime(db, tenantId, pricedItems, config) {
  const ids = new Set(
    pricedItems.flatMap((item) => [
      item.productId,
      ...(item.comboChildren ?? []).map((child) => child.productId),
    ])
  );

  const products = await db.product.findMany({
    where: { tenantId, id: { in: [...ids] } },
    select: { id: true, type: true, prepTimeValue: true, prepTimeUnit: true },
  });
  const byId = new Map(products.map((product) => [product.id, product]));

  return resolvePrepTime(
    pricedItems.map((item) => ({
      product: byId.get(item.productId),
      components: (item.comboChildren ?? []).map((child) => byId.get(child.productId)),
    })),
    prepTimeOf(config)
  );
}
