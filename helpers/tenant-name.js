// `Tenant.name` es el nombre con el que se dio de alta; `TenantConfig.storeName` es
// el que el admin edita y el que muestra la tienda. Los mails firmaban con el
// primero, así que renombrar la tienda en el panel no les llegaba.
export const TENANT_NAME_SELECT = {
  name: true,
  config: { select: { storeName: true } },
};

export function tenantDisplayName(tenant) {
  return tenant?.config?.storeName || tenant?.name;
}
