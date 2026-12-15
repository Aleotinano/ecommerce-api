-- Cobrar online es una decisión aparte de conectar la cuenta, que también sirve solo
-- para leer transferencias.
ALTER TABLE "TenantConfig" ADD COLUMN "mercadoPagoCheckoutEnabled" BOOLEAN NOT NULL DEFAULT false;

-- Hasta acá la cuenta conectada alcanzaba: quien ya cobraba sigue cobrando.
UPDATE "TenantConfig" SET "mercadoPagoCheckoutEnabled" = true WHERE "mercadoPagoUserId" IS NOT NULL;
