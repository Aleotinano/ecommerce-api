-- Campos sin efecto en ningún lado (revisión de TenantConfig, T3):
-- * allowCartGuest: todos compran como invitados, el carrito no lo leía.
-- * productVariantsEnabled: se deriva de los datos (más de una variante = hay selector).
-- * seoKeywords: los buscadores ignoran la meta keywords.
ALTER TABLE "TenantConfig" DROP COLUMN "allowCartGuest",
DROP COLUMN "productVariantsEnabled",
DROP COLUMN "seoKeywords";
