-- CreateEnum
CREATE TYPE "PrepTimeUnit" AS ENUM ('MINUTES', 'HOURS', 'DAYS');

-- AlterTable
ALTER TABLE "TenantConfig" ADD COLUMN     "prepTimeUnit" "PrepTimeUnit",
ADD COLUMN     "prepTimeValue" INTEGER,
ADD COLUMN     "workDays" INTEGER[] DEFAULT ARRAY[0, 1, 2, 3, 4, 5, 6]::INTEGER[];

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "prepTimeUnit" "PrepTimeUnit",
ADD COLUMN     "prepTimeValue" INTEGER;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "estimatedReadyDate" DATE,
ADD COLUMN     "estimatedReadyTime" TEXT,
ADD COLUMN     "prepTimeUnit" "PrepTimeUnit",
ADD COLUMN     "prepTimeValue" INTEGER;

-- Un número sin unidad (o al revés) no es una duración.
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_prep_time_check"
  CHECK (("prepTimeValue" IS NULL) = ("prepTimeUnit" IS NULL) AND ("prepTimeValue" IS NULL OR "prepTimeValue" >= 0));
ALTER TABLE "Product" ADD CONSTRAINT "Product_prep_time_check"
  CHECK (("prepTimeValue" IS NULL) = ("prepTimeUnit" IS NULL) AND ("prepTimeValue" IS NULL OR "prepTimeValue" >= 0));
ALTER TABLE "Order" ADD CONSTRAINT "Order_prep_time_check"
  CHECK (("prepTimeValue" IS NULL) = ("prepTimeUnit" IS NULL) AND ("prepTimeValue" IS NULL OR "prepTimeValue" >= 0));

-- Sin ningún día de trabajo no hay fecha que calcular.
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_work_days_check"
  CHECK (cardinality("workDays") > 0 AND "workDays" <@ ARRAY[0, 1, 2, 3, 4, 5, 6]);
