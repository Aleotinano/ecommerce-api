-- "Promos" son descuentos por cantidad: el modelo pasa a llamarse como lo nombra el
-- negocio. RENAME y no DROP/CREATE: conserva los datos. La API pública sigue en
-- /promos hasta que el front migre.

ALTER TABLE "Promo" RENAME TO "Discount";
ALTER TABLE "PromoTier" RENAME TO "DiscountTier";
ALTER TABLE "PromoProduct" RENAME TO "DiscountProduct";

ALTER TABLE "DiscountTier" RENAME COLUMN "promoId" TO "discountId";
ALTER TABLE "DiscountProduct" RENAME COLUMN "promoId" TO "discountId";

ALTER SEQUENCE "Promo_id_seq" RENAME TO "Discount_id_seq";
ALTER SEQUENCE "PromoTier_id_seq" RENAME TO "DiscountTier_id_seq";
ALTER SEQUENCE "PromoProduct_id_seq" RENAME TO "DiscountProduct_id_seq";

ALTER TABLE "Discount" RENAME CONSTRAINT "Promo_pkey" TO "Discount_pkey";
ALTER TABLE "DiscountTier" RENAME CONSTRAINT "PromoTier_pkey" TO "DiscountTier_pkey";
ALTER TABLE "DiscountProduct" RENAME CONSTRAINT "PromoProduct_pkey" TO "DiscountProduct_pkey";

ALTER INDEX "Promo_tenantId_idx" RENAME TO "Discount_tenantId_idx";
ALTER INDEX "PromoTier_tenantId_idx" RENAME TO "DiscountTier_tenantId_idx";
ALTER INDEX "PromoTier_promoId_minQty_key" RENAME TO "DiscountTier_discountId_minQty_key";
ALTER INDEX "PromoProduct_tenantId_idx" RENAME TO "DiscountProduct_tenantId_idx";
ALTER INDEX "PromoProduct_productId_idx" RENAME TO "DiscountProduct_productId_idx";
ALTER INDEX "PromoProduct_promoId_productId_key" RENAME TO "DiscountProduct_discountId_productId_key";

ALTER TABLE "Discount" RENAME CONSTRAINT "Promo_tenantId_fkey" TO "Discount_tenantId_fkey";
ALTER TABLE "DiscountTier" RENAME CONSTRAINT "PromoTier_promoId_fkey" TO "DiscountTier_discountId_fkey";
ALTER TABLE "DiscountTier" RENAME CONSTRAINT "PromoTier_tenantId_fkey" TO "DiscountTier_tenantId_fkey";
ALTER TABLE "DiscountProduct" RENAME CONSTRAINT "PromoProduct_promoId_fkey" TO "DiscountProduct_discountId_fkey";
ALTER TABLE "DiscountProduct" RENAME CONSTRAINT "PromoProduct_productId_fkey" TO "DiscountProduct_productId_fkey";
ALTER TABLE "DiscountProduct" RENAME CONSTRAINT "PromoProduct_tenantId_fkey" TO "DiscountProduct_tenantId_fkey";
