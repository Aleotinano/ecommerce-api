-- Corregía los km de los escalones. Con precios fijos no entra en ninguna cuenta. Su CHECK se va con la columna.
ALTER TABLE "TenantConfig" DROP COLUMN "deliveryDistanceFactor";
