-- Movimientos de cuenta: la plata que entra al alias/CVU de Mercado Pago del
-- tenant, importada por polling y vinculada a mano a una orden desde la bandeja.
-- Ver services/movements/ y docs/servicios/dominio/Movimientos.md.
-- CreateEnum
CREATE TYPE "MovementSource" AS ENUM ('MERCADOPAGO');

-- CreateEnum
CREATE TYPE "MovementStatus" AS ENUM ('UNMATCHED', 'LINKED', 'IGNORED');

-- AlterTable
ALTER TABLE "TenantConfig" ADD COLUMN     "mercadoPagoAccessToken" TEXT,
ADD COLUMN     "mercadoPagoUserId" TEXT;

-- CreateTable
CREATE TABLE "AccountMovement" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "source" "MovementSource" NOT NULL,
    "externalId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "payerName" TEXT,
    "payerDocument" TEXT,
    "description" TEXT,
    "raw" JSONB NOT NULL,
    "status" "MovementStatus" NOT NULL DEFAULT 'UNMATCHED',
    "orderId" INTEGER,
    "orderPaymentId" INTEGER,
    "linkedById" INTEGER,
    "linkedAt" TIMESTAMP(3),
    "ignoredById" INTEGER,
    "ignoredAt" TIMESTAMP(3),
    "ignoreNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountMovement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AccountMovement_orderPaymentId_key" ON "AccountMovement"("orderPaymentId");

-- CreateIndex
CREATE INDEX "AccountMovement_tenantId_status_receivedAt_idx" ON "AccountMovement"("tenantId", "status", "receivedAt");

-- CreateIndex
CREATE INDEX "AccountMovement_orderId_idx" ON "AccountMovement"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountMovement_tenantId_source_externalId_key" ON "AccountMovement"("tenantId", "source", "externalId");

-- AddForeignKey
ALTER TABLE "AccountMovement" ADD CONSTRAINT "AccountMovement_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountMovement" ADD CONSTRAINT "AccountMovement_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountMovement" ADD CONSTRAINT "AccountMovement_orderPaymentId_fkey" FOREIGN KEY ("orderPaymentId") REFERENCES "OrderPayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- CHECK: el monto es SIEMPRE positivo, mismo criterio que
-- "OrderPayment_amount_positive_check". Se agrega a mano porque `@@check` no existe
-- en el DSL de Prisma.
ALTER TABLE "AccountMovement" ADD CONSTRAINT "AccountMovement_amount_positive_check" CHECK ("amount" > 0);

-- CHECK: token y cuenta van juntos. Un token sin `mercadoPagoUserId` importaría sin
-- poder distinguir la plata que entró de la que salió; un id sin token es una
-- cuenta conectada que no se puede leer.
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_mercadopago_account_check" CHECK (
  ("mercadoPagoAccessToken" IS NULL) = ("mercadoPagoUserId" IS NULL)
);
