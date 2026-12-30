-- El orden en que el comercio acomoda sus zonas en el panel. Las que ya había quedan
-- empatadas en 0 y salen por id, como hasta ahora.
ALTER TABLE "DeliveryZone" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;
