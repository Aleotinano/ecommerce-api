-- Reparto por vueltas, entrega separada de la rendición.
--
-- Hasta acá despachar era un sello sobre la orden y «entregado» era COMPLETED. Eso
-- metía en la caja, al marcar la entrega, plata que seguía en el bolsillo del
-- cadete. Ahora:
--
--   - `DeliveryRun` es una SALIDA de un cadete. `departedAt` separa «Por salir» de
--     «En camino», y sale la vuelta entera, no cada pedido.
--   - La entrega solo se sella (`deliveredAt`). Completar —el cobro al libro y a la
--     caja— pasa a hacerlo la rendición (`CourierSettlement`), en lote.
--   - El estado de reparto NO se guarda: lo deriva `deliveryStateOf`
--     (services/orders/delivery-state.js). Tampoco es un valor de `OrderStatus`, por
--     lo mismo que no lo fue el despacho (ver 20260902122000_add_courier_and_dispatch).

CREATE TYPE "DeliveryActor" AS ENUM ('STAFF', 'COURIER');

ALTER TABLE "CashMovement" ADD COLUMN "courierSettlementId" INTEGER;

ALTER TABLE "Order"
    ADD COLUMN "attemptFailedAt" TIMESTAMP(3),
    ADD COLUMN "attemptFailedReason" TEXT,
    ADD COLUMN "collectedVia" "PaymentChannel",
    ADD COLUMN "courierSettlementId" INTEGER,
    ADD COLUMN "deliveredAt" TIMESTAMP(3),
    ADD COLUMN "deliveredBy" "DeliveryActor",
    ADD COLUMN "deliveredById" INTEGER,
    ADD COLUMN "deliveryRunId" INTEGER,
    ADD COLUMN "retryQueuedAt" TIMESTAMP(3),
    ADD COLUMN "runPosition" INTEGER,
    ADD COLUMN "stockCommittedAt" TIMESTAMP(3);

CREATE TABLE "DeliveryRun" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "courierId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" INTEGER,
    "departedAt" TIMESTAMP(3),
    "departedById" INTEGER,
    "lastEventAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryRun_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "CourierSettlement" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "courierId" INTEGER NOT NULL,
    "expectedCash" DOUBLE PRECISION NOT NULL,
    "transferTotal" DOUBLE PRECISION NOT NULL,
    "receivedCash" DOUBLE PRECISION NOT NULL,
    "difference" DOUBLE PRECISION NOT NULL,
    "note" TEXT,
    "cashSessionId" INTEGER,
    "createdById" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourierSettlement_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DeliveryRun_tenantId_courierId_idx" ON "DeliveryRun"("tenantId", "courierId");
CREATE UNIQUE INDEX "DeliveryRun_id_courierId_key" ON "DeliveryRun"("id", "courierId");
CREATE INDEX "CourierSettlement_tenantId_courierId_idx" ON "CourierSettlement"("tenantId", "courierId");
CREATE UNIQUE INDEX "CourierSettlement_id_courierId_key" ON "CourierSettlement"("id", "courierId");
CREATE INDEX "CashMovement_courierSettlementId_idx" ON "CashMovement"("courierSettlementId");
CREATE INDEX "Order_deliveryRunId_idx" ON "Order"("deliveryRunId");
CREATE INDEX "Order_courierSettlementId_idx" ON "Order"("courierSettlementId");

-- Una sola vuelta «por salir» por cadete: ESA es «su próxima vuelta», adonde cae lo
-- que se le asigna mientras está en la calle. Índice PARCIAL, así que no es
-- declarable en schema.prisma (mismo caso que "UserAddress_user_default_key").
CREATE UNIQUE INDEX "DeliveryRun_courier_pending_key"
    ON "DeliveryRun"("courierId") WHERE "departedAt" IS NULL;

ALTER TABLE "DeliveryRun" ADD CONSTRAINT "DeliveryRun_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DeliveryRun" ADD CONSTRAINT "DeliveryRun_courierId_fkey"
    FOREIGN KEY ("courierId") REFERENCES "Courier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CourierSettlement" ADD CONSTRAINT "CourierSettlement_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CourierSettlement" ADD CONSTRAINT "CourierSettlement_courierId_fkey"
    FOREIGN KEY ("courierId") REFERENCES "Courier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- FKs COMPUESTAS con el cadete de la orden: la base rechaza una orden de Cris
-- colgada de una vuelta —o de una rendición— de Pau. Con MATCH SIMPLE una columna
-- NULL apaga el chequeo, por eso los CHECK de más abajo exigen el cadete.
ALTER TABLE "Order" ADD CONSTRAINT "Order_deliveryRunId_courierId_fkey"
    FOREIGN KEY ("deliveryRunId", "courierId") REFERENCES "DeliveryRun"("id", "courierId")
    ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "Order" ADD CONSTRAINT "Order_courierSettlementId_courierId_fkey"
    FOREIGN KEY ("courierSettlementId", "courierId") REFERENCES "CourierSettlement"("id", "courierId")
    ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Filas a medio escribir que el servicio nunca debería producir.
ALTER TABLE "Order" ADD CONSTRAINT "Order_delivery_run_check" CHECK (
    ("deliveryRunId" IS NULL AND "runPosition" IS NULL)
    OR ("deliveryRunId" IS NOT NULL AND "runPosition" IS NOT NULL AND "courierId" IS NOT NULL)
);

ALTER TABLE "Order" ADD CONSTRAINT "Order_attempt_failed_check" CHECK (
    ("attemptFailedAt" IS NOT NULL AND "deliveryRunId" IS NOT NULL)
    OR ("attemptFailedAt" IS NULL AND "attemptFailedReason" IS NULL AND "retryQueuedAt" IS NULL)
);

-- `deliveredById` es de un User: una entrega que marcó el cadete no tiene uno.
ALTER TABLE "Order" ADD CONSTRAINT "Order_delivered_check" CHECK (
    ("deliveredAt" IS NULL AND "deliveredBy" IS NULL AND "deliveredById" IS NULL AND "collectedVia" IS NULL)
    OR (
        "deliveredAt" IS NOT NULL AND "deliveredBy" IS NOT NULL AND "deliveryRunId" IS NOT NULL
        AND ("deliveredBy" = 'STAFF' OR "deliveredById" IS NULL)
    )
);

-- En la puerta se cobra en efectivo o por transferencia. MercadoPago no pasa por
-- el cadete.
ALTER TABLE "Order" ADD CONSTRAINT "Order_collected_via_check" CHECK (
    "collectedVia" IS NULL OR "collectedVia" IN ('CASH', 'TRANSFER')
);

ALTER TABLE "Order" ADD CONSTRAINT "Order_settlement_check" CHECK (
    "courierSettlementId" IS NULL OR "deliveredAt" IS NOT NULL
);

-- Montos siempre positivos, y la diferencia es exactamente recibido − esperado: si
-- se pudiera guardar otra cosa, la nota explicaría un número que no es el que entró
-- a la caja. Distinta de cero exige nota (medio centavo de tolerancia, la misma que
-- MONEY_EPS en services/orders/state.js).
ALTER TABLE "CourierSettlement" ADD CONSTRAINT "CourierSettlement_amounts_check" CHECK (
    "expectedCash" >= 0 AND "transferTotal" >= 0 AND "receivedCash" >= 0
    AND abs("difference" - ("receivedCash" - "expectedCash")) < 0.005
);
ALTER TABLE "CourierSettlement" ADD CONSTRAINT "CourierSettlement_difference_note_check" CHECK (
    abs("difference") < 0.005 OR btrim(coalesce("note", '')) <> ''
);

-- BACKFILL:BEGIN
-- Lo que hoy está despachado y abierto pasa a una vuelta por cadete, YA SALIDA:
-- hasta esta migración asignar y salir eran el mismo instante (el comentario de
-- `deliveryStatusOf` en controllers/orders.js lo decía así), así que la fecha de
-- salida más honesta es el primer despacho. Idempotente (`deliveryRunId IS NULL`):
-- tests/delivery-runs-migration.test.js vuelve a correr este bloque.
WITH abiertas AS (
    SELECT "tenantId", "courierId", min("dispatchedAt") AS desde, max("dispatchedAt") AS hasta
    FROM "Order"
    WHERE "courierId" IS NOT NULL
      AND "deliveryRunId" IS NULL
      AND "status" NOT IN ('COMPLETED', 'CANCELLED')
    GROUP BY "tenantId", "courierId"
)
INSERT INTO "DeliveryRun" ("tenantId", "courierId", "createdAt", "departedAt", "lastEventAt")
SELECT "tenantId", "courierId", desde, desde, hasta FROM abiertas;

WITH paradas AS (
    SELECT o."id",
           r."id" AS run_id,
           row_number() OVER (PARTITION BY r."id" ORDER BY o."dispatchedAt", o."id") AS pos
    FROM "Order" o
    JOIN LATERAL (
        SELECT dr."id"
        FROM "DeliveryRun" dr
        WHERE dr."courierId" = o."courierId" AND dr."tenantId" = o."tenantId"
        ORDER BY dr."id" DESC
        LIMIT 1
    ) r ON true
    WHERE o."courierId" IS NOT NULL
      AND o."deliveryRunId" IS NULL
      AND o."status" NOT IN ('COMPLETED', 'CANCELLED')
)
UPDATE "Order" o
SET "deliveryRunId" = p.run_id, "runPosition" = p.pos
FROM paradas p
WHERE o."id" = p."id";
-- BACKFILL:END
