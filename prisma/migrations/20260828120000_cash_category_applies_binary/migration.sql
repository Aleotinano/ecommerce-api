-- `applies` deja de ser una regla validada al cargar un movimiento (ver
-- CASH_CATEGORY_KIND_MISMATCH, que se elimina del código) y pasa a ser solo una
-- pista para el picker del panel. Ya no hace falta el valor BOTH.
--
-- Las etiquetas que estaban en BOTH pasan a EXPENSE. No se pierde ninguna ni se
-- toca un movimiento: EXPENSE sigue siendo elegible para cualquier tipo, porque
-- el backend ya no valida `applies` contra `type`.
UPDATE "CashCategory" SET "applies" = 'EXPENSE' WHERE "applies" = 'BOTH';

ALTER TYPE "CashCategoryApplies" RENAME TO "CashCategoryApplies_old";
CREATE TYPE "CashCategoryApplies" AS ENUM ('INCOME', 'EXPENSE');
ALTER TABLE "CashCategory" ALTER COLUMN "applies" DROP DEFAULT;
ALTER TABLE "CashCategory" ALTER COLUMN "applies" TYPE "CashCategoryApplies"
  USING ("applies"::text::"CashCategoryApplies");
ALTER TABLE "CashCategory" ALTER COLUMN "applies" SET DEFAULT 'EXPENSE';
DROP TYPE "CashCategoryApplies_old";
