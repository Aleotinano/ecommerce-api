-- La caja se achica a lo que el local realmente hace: una persona la abre, una
-- persona la cierra, y se cuenta UN solo saldo (el efectivo del cajón).
--
-- Se van tres cosas que nunca se usaron:
--   1. el horario (`cashSchedule`) y todo el automatismo que colgaba de él —
--      apertura automática, vencimiento, cierre sin conteo;
--   2. el arqueo del saldo de transferencias (esperado / contado / diferencia):
--      nadie chequea el banco al cerrar el turno;
--   3. la reapertura automática al cerrar (eso vive en el servicio, no acá).
--
-- Sobrevive `transferTotal`: es el NETO que entró por transferencia en el turno,
-- un dato de flujo que sale gratis de sumar los movimientos. Lo que se va es
-- pretender contarlo.

-- El CHECK de completitud del cierre referencia tres de las columnas que se van:
-- se dropea antes y se recrea al final.
ALTER TABLE "CashRegisterSession" DROP CONSTRAINT "CashRegisterSession_close_complete_check";

ALTER TABLE "TenantConfig" DROP COLUMN "cashSchedule";

-- Postgres se lleva con cada columna los CHECK que la referencian
-- ("CashRegisterSession_opening_transfer_nonneg_check" con `openingTransferAmount`).
ALTER TABLE "CashRegisterSession"
  DROP COLUMN "label",
  DROP COLUMN "expiresAt",
  DROP COLUMN "trigger",
  DROP COLUMN "closedWithoutCount",
  DROP COLUMN "openingTransferAmount",
  DROP COLUMN "expectedTransferAmount",
  DROP COLUMN "countedTransferAmount",
  DROP COLUMN "transferDifference";

DROP TYPE "CashSessionTrigger";

-- La regla vuelve a ser la simple: un turno cerrado tiene conteo, porque ya no
-- existe nadie que pueda cerrar sin contar.
--
-- NOT VALID a propósito: los turnos que el sistema cerró por vencimiento quedaron
-- con `countedCashAmount` NULL y son historia legítima —nadie contó, y backfillear
-- un conteo sería inventar plata—. La regla aplica de acá en adelante; validarla
-- contra el pasado haría fallar la migración en cualquier base con esa historia.
ALTER TABLE "CashRegisterSession" ADD CONSTRAINT "CashRegisterSession_close_complete_check" CHECK (
  ("status" = 'OPEN'   AND "closedAt" IS NULL     AND "countedCashAmount" IS NULL) OR
  ("status" = 'CLOSED' AND "closedAt" IS NOT NULL AND "countedCashAmount" IS NOT NULL)
) NOT VALID;
