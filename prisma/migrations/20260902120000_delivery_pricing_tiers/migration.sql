-- Precio de envío por escalones de distancia, opt-in por tenant.
--
-- Por qué escalones y no una fórmula continua (base + $/km): el negocio piensa
-- en escalones ("hasta 5 km, $1500"), no en una recta, y es el mismo criterio
-- de diseño que ya vive en `PromoTier`. Una fórmula continua da precios raros
-- ($1.847) y expone en cada pedido el error de medir en línea recta.
--
-- Por qué haversine y no una API de geocoding/distancia: las coordenadas del
-- cliente ya viajan hoy en `Order.addressLat/Lng` (las manda el front), así que
-- calcular la distancia entre dos puntos es una fórmula de ~20 líneas sin red,
-- sin key y sin costo por request. La diferencia entre línea recta y calle real
-- se absorbe con `deliveryDistanceFactor` (abajo) y con el ancho de cada
-- escalón — no hace falta pagarle a Google para una tienda de este volumen.
--
-- Qué NO se guarda: la distancia calculada de cada orden. Es un derivado de dos
-- coordenadas que ya están guardadas (el origen del tenant y `Order.addressLat/
-- Lng`), y guardarla sería una segunda fuente que se desactualiza si cambia el
-- factor de corrección o las coordenadas del local.
CREATE TABLE "DeliveryTier" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "maxKm" DOUBLE PRECISION NOT NULL,
    "price" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryTier_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DeliveryTier_tenantId_idx" ON "DeliveryTier"("tenantId");
CREATE UNIQUE INDEX "DeliveryTier_tenantId_maxKm_key" ON "DeliveryTier"("tenantId", "maxKm");

ALTER TABLE "DeliveryTier" ADD CONSTRAINT "DeliveryTier_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Un escalón de 0 km no alcanza a ninguna dirección; uno negativo no significa nada.
ALTER TABLE "DeliveryTier" ADD CONSTRAINT "DeliveryTier_maxKm_positive_check"
    CHECK ("maxKm" > 0);
-- El envío puede ser gratis (0, ver TenantConfig.deliveryFreeFrom) pero un
-- escalón no puede devolver plata.
ALTER TABLE "DeliveryTier" ADD CONSTRAINT "DeliveryTier_price_nonnegative_check"
    CHECK ("price" >= 0);

-- Los cinco campos nuevos de TenantConfig, todos con default = comportamiento
-- de hoy: `deliveryPricingEnabled` en false reproduce exactamente lo que pasa
-- ahora para todos los tenants existentes (sin backfill posible ni necesario).
ALTER TABLE "TenantConfig"
    ADD COLUMN "deliveryPricingEnabled" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "deliveryOriginLat" DOUBLE PRECISION,
    ADD COLUMN "deliveryOriginLng" DOUBLE PRECISION,
    ADD COLUMN "deliveryDistanceFactor" DOUBLE PRECISION NOT NULL DEFAULT 1.3,
    ADD COLUMN "deliveryFreeFrom" DOUBLE PRECISION;

-- Media coordenada no es un origen.
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_delivery_origin_pair_check"
    CHECK (("deliveryOriginLat" IS NULL) = ("deliveryOriginLng" IS NULL));
-- Rango geográfico real: una coordenada fuera de rango es un lat/lng invertido
-- o un dato basura, no un local en el fin del mundo.
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_delivery_origin_range_check"
    CHECK (
        "deliveryOriginLat" IS NULL
        OR ("deliveryOriginLat" BETWEEN -90 AND 90 AND "deliveryOriginLng" BETWEEN -180 AND 180)
    );
-- Prender el cobro de envío sin saber dónde está el local deja TODA dirección
-- fuera de zona (nada con qué medir la distancia). Es la invariante que hace
-- que el flag no se pueda prender a medias.
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_delivery_origin_required_check"
    CHECK (NOT "deliveryPricingEnabled" OR "deliveryOriginLat" IS NOT NULL);
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_delivery_factor_check"
    CHECK ("deliveryDistanceFactor" >= 1 AND "deliveryDistanceFactor" <= 3);
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_delivery_free_from_check"
    CHECK ("deliveryFreeFrom" IS NULL OR "deliveryFreeFrom" > 0);
