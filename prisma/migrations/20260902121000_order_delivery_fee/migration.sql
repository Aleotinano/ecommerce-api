-- `Order.total` pasa a ser MERCADERÍA + ENVÍO.
--
-- La alternativa era dejar `total` como mercadería y sumar el envío en cada
-- punto que cobra. Se descarta: `expectedByChannel`, `paymentSummary`,
-- `buildSettlementEntries`, el vuelto de `cashChange`, el guard de pago MIXED y
-- el settlement al COMPLETED derivan TODOS de `order.total`
-- (services/orders/state.js). Un envío afuera del total obliga a acordarse de
-- sumarlo en cinco lugares, y el primero que se olvide deja un arqueo que no
-- cierra.
--
-- Separada de la migración anterior a propósito: aquella crea la CAPACIDAD de
-- cotizar; ésta cambia el SIGNIFICADO de `Order.total`, que es el cambio con
-- consecuencias (motor de caja, estadísticas, contrato del checkout).
--
-- NULLABLE y sin default: las órdenes que ya existen quedan en NULL, que
-- significa "no se cobró envío" — su `total` sigue siendo exactamente el que
-- era. NO hay backfill: recalcular el envío de una orden vieja sería inventar
-- un precio que nadie pactó.
ALTER TABLE "Order" ADD COLUMN "deliveryFee" DOUBLE PRECISION;

ALTER TABLE "Order" ADD CONSTRAINT "Order_delivery_fee_nonnegative_check"
    CHECK ("deliveryFee" IS NULL OR "deliveryFee" >= 0);
-- Un retiro en el local no tiene envío que cobrar. Sin este CHECK, un review
-- que cambia DELIVERY→PICKUP y se olvida de limpiar el monto deja una orden
-- cobrando un envío que nadie hizo.
ALTER TABLE "Order" ADD CONSTRAINT "Order_delivery_fee_requires_delivery_check"
    CHECK ("deliveryFee" IS NULL OR "fulfillmentMethod" = 'DELIVERY');
