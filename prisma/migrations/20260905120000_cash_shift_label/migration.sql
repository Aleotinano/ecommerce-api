-- El turno de caja vuelve a tener nombre: matutino, vespertino o nocturno.
--
-- Lo elige quien abre la caja, con el que corresponde a la hora ya presugerido. Es
-- SOLO un rótulo: no abre turnos, no los vence, no los cierra y no bloquea ningún
-- cobro — la caja sigue siendo 100% manual. Nada que ver con el `cashSchedule` que
-- se borró ayer en 20260904120000_cash_register_simplify, que sí manejaba plata.
--
-- Hace falta porque el `id` no sirve de nombre: es un autoincrement global de la
-- tabla, así que el primer turno de un local puede salir "#487". Y "el turno de la
-- tarde" es como lo nombra la gente.
--
-- Aditiva y sin backfill: los turnos anteriores quedan con `shift` NULL, que es lo
-- correcto — inventar en qué franja se abrieron sería escribir un dato que nadie
-- declaró. El Excel de un turno viejo cae a mostrar solo la fecha y la hora.

-- CreateEnum
CREATE TYPE "CashShift" AS ENUM ('MORNING', 'AFTERNOON', 'NIGHT');

-- AlterTable
ALTER TABLE "CashRegisterSession" ADD COLUMN "shift" "CashShift";

-- A qué hora arranca cada turno, por tenant: tres horas de INICIO
-- (`{ "morning": "06:00", "afternoon": "13:00", "night": "20:00" }`), no tres rangos.
-- Con inicios el día se parte en tres sin huecos ni solapes posibles. NULL = los
-- defaults del código, que es como arranca todo tenant existente.
ALTER TABLE "TenantConfig" ADD COLUMN "cashShiftStarts" JSONB;
