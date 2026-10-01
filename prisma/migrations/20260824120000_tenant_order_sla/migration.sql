-- Tiempos de entrega tolerados por estado: el semáforo del tablero de órdenes.
--
-- El panel ya pinta cada card verde/naranja/rojo según hace cuánto que la orden
-- espera, pero hasta ahora no tenía de dónde sacar los umbrales. Son minutos por
-- código de estado:
--
--   { "NEW": { "warn": 5, "late": 10 }, "PROCESSING": { "warn": 20, "late": 35 } }
--
-- Nullable y SIN default a propósito: null (o `{}`) es "este tenant no configuró
-- semáforo" y el tablero sale neutro, que es exactamente lo que corresponde para
-- todos los tenants existentes. Un estado ausente del mapa tampoco se pinta.
ALTER TABLE "TenantConfig" ADD COLUMN "orderSlaTargets" JSONB;

-- Mismo CHECK de forma que `themeSections` y por el mismo motivo: en un campo Json?
-- de Prisma, escribir `null` guarda el VALOR JSON null ('null'::jsonb), que no es un
-- objeto. Sin esta restricción esa fila se guarda y explota recién al leerla. El
-- lado de la aplicación lo cubre JSON_NULLABLE_FIELDS en services/tenant-config.js,
-- que traduce ese null a Prisma.DbNull.
ALTER TABLE "TenantConfig" ADD CONSTRAINT "TenantConfig_order_sla_targets_object_check" CHECK (
  "orderSlaTargets" IS NULL OR jsonb_typeof("orderSlaTargets") = 'object'
);
