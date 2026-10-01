-- El personal del local con permisos por rol.
--
-- Dos roles nuevos: CASHIER (Cajero: Caja/Mostrador y Órdenes) y COURIER (el
-- repartidor que entra a «Mis envíos»). Qué puede hacer cada rol no vive en la base:
-- lo dice el mapa de lib/permissions.js, que es la única copia.
ALTER TYPE "Role" ADD VALUE 'CASHIER';
ALTER TYPE "Role" ADD VALUE 'COURIER';

-- Una cuenta del equipo se desactiva, no se borra: la nombran cobros, aperturas de
-- caja y entregas marcadas.
ALTER TABLE "User" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;

-- La cuenta del repartidor, opcional: sin ella sigue funcionando con el link de
-- WhatsApp. SET NULL: si alguna vez se borra el usuario, el repartidor —y sus
-- vueltas y rendiciones— se quedan.
ALTER TABLE "Courier" ADD COLUMN "userId" INTEGER;
CREATE UNIQUE INDEX "Courier_userId_key" ON "Courier"("userId");
ALTER TABLE "Courier" ADD CONSTRAINT "Courier_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
