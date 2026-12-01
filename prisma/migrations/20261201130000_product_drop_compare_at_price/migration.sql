-- Precio tachado de los combos: ningún front lo mostraba. Los "AHORRÁ $X" de
-- punto-healthy siguen en sus datos fuente (prisma/punto-healthy, campo `savings`).
ALTER TABLE "Product" DROP COLUMN "compareAtPrice";
