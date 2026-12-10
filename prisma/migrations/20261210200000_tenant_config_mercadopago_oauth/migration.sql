-- Cuenta de Mercado Pago conectada por OAuth: el token vence a los 180 días y se
-- renueva con el refresh token (cifrado igual que el access token).
ALTER TABLE "TenantConfig" ADD COLUMN "mercadoPagoRefreshToken" TEXT,
ADD COLUMN "mercadoPagoTokenExpiresAt" TIMESTAMP(3);

-- Sin access token no hay nada que renovar.
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_mercadopago_refresh_check"
  CHECK ("mercadoPagoRefreshToken" IS NULL OR "mercadoPagoAccessToken" IS NOT NULL);
