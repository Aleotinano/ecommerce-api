-- Un precio de envío para todo el mapa (base + km) y zonas sin precio, que solo dicen dónde
-- se entrega. Reemplaza a los escalones por distancia y al precio por zona.

-- Nadie puede quedar cobrando sin precio: el comercio lo vuelve a prender desde Envíos.
UPDATE "TenantConfig" SET "deliveryPricingEnabled" = false WHERE "deliveryPricingEnabled";

ALTER TABLE "TenantConfig"
    DROP COLUMN "deliveryZonesEnabled",
    ADD COLUMN "deliveryBasePrice" DOUBLE PRECISION,
    ADD COLUMN "deliveryPricePerKm" DOUBLE PRECISION,
    ADD COLUMN "deliveryMaxKm" DOUBLE PRECISION;

ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_delivery_base_price_check"
    CHECK ("deliveryBasePrice" IS NULL OR "deliveryBasePrice" >= 0);
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_delivery_price_per_km_check"
    CHECK ("deliveryPricePerKm" IS NULL OR "deliveryPricePerKm" > 0);
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_delivery_max_km_check"
    CHECK ("deliveryMaxKm" IS NULL OR "deliveryMaxKm" > 0);
-- Hermano de TenantConfig_delivery_origin_required_check. Que además haya dónde entregar
-- depende de DeliveryZone, así que eso lo cuida la API.
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_delivery_price_required_check"
    CHECK (NOT "deliveryPricingEnabled" OR "deliveryBasePrice" IS NOT NULL);

DROP TABLE "DeliveryTier";

-- Las zonas del modelo anterior nunca se publicaron y no tienen color ni departamentos.
DELETE FROM "DeliveryZone";
ALTER TABLE "DeliveryZone"
    DROP COLUMN "price",
    DROP COLUMN "polygon",
    ADD COLUMN "delivers" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN "color" TEXT,
    ADD COLUMN "departments" TEXT[] DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "shape" JSONB NOT NULL;
