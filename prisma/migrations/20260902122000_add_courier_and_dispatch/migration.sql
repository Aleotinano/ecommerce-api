-- Repartidores del tenant y el sello de despacho de la orden.
--
-- `Courier` es una tabla suelta a propósito: no es un `User` y no entra al
-- enum `Role`. Un repartidor no se loguea, no ve pedidos y no tiene permisos
-- — el "acceso" que tiene es el link de WhatsApp que le manda el admin al
-- despachar (lib/whatsapp-link.js, buildCourierWhatsappLink). Convertirlo en
-- User habría obligado a inventarle email, password y verificación para algo
-- que solo necesita nombre y teléfono.
--
-- El despacho NO es un estado nuevo de `OrderStatus`: es ortogonal a READY
-- (un pedido puede estar READY sin repartidor asignado, y uno despachado
-- sigue READY hasta que se entrega). Agregar DISPATCHED al enum rompería el
-- pipeline congelado de ORDER_STATUS_CODES, los contadores del tablero y la
-- distribución de Estadísticas. Mismo criterio y misma forma que
-- `archivedAt`/`archivedById`.
CREATE TABLE "Courier" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Courier_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Courier_tenantId_idx" ON "Courier"("tenantId");
CREATE UNIQUE INDEX "Courier_tenantId_phone_key" ON "Courier"("tenantId", "phone");

ALTER TABLE "Courier" ADD CONSTRAINT "Courier_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Courier" ADD CONSTRAINT "Courier_name_not_blank_check" CHECK (btrim("name") <> '');
ALTER TABLE "Courier" ADD CONSTRAINT "Courier_phone_not_blank_check" CHECK (btrim("phone") <> '');

ALTER TABLE "Order"
    ADD COLUMN "courierId" INTEGER,
    ADD COLUMN "dispatchedAt" TIMESTAMP(3),
    ADD COLUMN "dispatchedById" INTEGER;

CREATE INDEX "Order_tenantId_dispatchedAt_idx" ON "Order"("tenantId", "dispatchedAt");
CREATE INDEX "Order_tenantId_courierId_idx" ON "Order"("tenantId", "courierId");

-- RESTRICT y no CASCADE: borrar un repartidor no puede borrar las órdenes que
-- llevó. El camino para sacarlo de circulación es `isActive: false`
-- (CourierModel.delete devuelve 409 COURIER_HAS_ORDERS si tiene órdenes).
ALTER TABLE "Order" ADD CONSTRAINT "Order_courierId_fkey"
    FOREIGN KEY ("courierId") REFERENCES "Courier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Coherencia del sello, mismo criterio que el CHECK de archivado: un despacho
-- es fecha + repartidor. `dispatchedById` puede ser NULL (un script, o un
-- despacho registrado sin sesión), pero una orden con repartidor y sin fecha
-- —o al revés— es una fila a medio escribir.
ALTER TABLE "Order" ADD CONSTRAINT "Order_dispatch_complete_check"
    CHECK (
        ("dispatchedAt" IS NULL AND "courierId" IS NULL AND "dispatchedById" IS NULL)
        OR ("dispatchedAt" IS NOT NULL AND "courierId" IS NOT NULL)
    );
