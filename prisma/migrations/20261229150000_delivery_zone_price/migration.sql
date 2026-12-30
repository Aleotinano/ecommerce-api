-- Precios fijos: uno general, otro opcional por zona, y un extra para las direcciones
-- lejanas. Reemplaza al precio por km, que nunca se publicó.

ALTER TABLE "TenantConfig"
    DROP COLUMN "deliveryPricePerKm",
    ADD COLUMN "deliveryFarKm" DOUBLE PRECISION,
    ADD COLUMN "deliveryFarExtra" DOUBLE PRECISION;

ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_delivery_far_check"
    CHECK (("deliveryFarKm" IS NULL) = ("deliveryFarExtra" IS NULL)
        AND ("deliveryFarKm" IS NULL OR ("deliveryFarKm" > 0 AND "deliveryFarExtra" > 0)));

ALTER TABLE "DeliveryZone" ADD COLUMN "price" DOUBLE PRECISION;
ALTER TABLE "DeliveryZone" ADD CONSTRAINT "DeliveryZone_price_check"
    CHECK ("price" IS NULL OR "price" >= 0);
