import { delPattern, hashParams, tenantNs } from "../../../../shared/infra/cache.js";

export const PRODUCTS_LIST_TTL = 180;
export const PRODUCT_DETAIL_TTL = 300;
export const VARIANT_OPTIONS_TTL = 600;

export function productsListKey(tenantId, params, isAdmin) {
  const filteredParams = { ...params, includeInactive: isAdmin };
  return `${tenantNs(tenantId)}:prod:list:${hashParams(filteredParams)}`;
}

export function productDetailKey(tenantId, productId) {
  return `${tenantNs(tenantId)}:prod:detail:${productId}`;
}

export function variantOptionsKey(tenantId) {
  return `${tenantNs(tenantId)}:prod:options`;
}

export async function invalidateProductsCache(tenantId) {
  await delPattern(`${tenantNs(tenantId)}:prod:*`);
}
