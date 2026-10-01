-- El producto declara EN QUÉ UNIDAD se vende: por unidad, por kilo, por litro.
--
-- Hasta hoy todo era implícitamente "por unidad": el precio de la variante era el
-- precio de uno y `quantity` contaba unidades. Una fiambrería o una rotisería que
-- vende por peso no tenía dónde decirlo y lo terminaba escribiendo en el nombre
-- ("Jamón crudo x kg"), que no se puede filtrar, no se puede traducir y se imprime
-- dos veces cuando el front ya pone la cantidad al lado.
--
-- Esto NO habilita venta fraccionada: `quantity` y `stock` siguen siendo enteros. Es
-- semántica y presentación — con `saleUnit = KG`, un "3" en el carrito son 3 kilos y
-- se imprime "3 kg". Vender medio kilo se sigue modelando con una variante de formato,
-- que es lo que mantiene el cálculo del total y el descuento de stock exactamente
-- iguales a como estaban antes de esta migración.
--
-- Va en Product y no en ProductVariant: las variantes son presentaciones del mismo
-- producto, y no existe el caso de dos presentaciones que se vendan en unidades
-- distintas (eso ya son dos productos).
--
-- Aditiva y con default: `UNIT` es literalmente lo que hacían todas las filas, así que
-- no hay backfill que inventar ni consulta que cambie de resultado.

-- CreateEnum
CREATE TYPE "SaleUnit" AS ENUM ('UNIT', 'DOZEN', 'PACK', 'PORTION', 'KG', 'GRAM', 'LITER', 'MILLILITER', 'METER', 'CENTIMETER');

-- AlterTable
ALTER TABLE "Product" ADD COLUMN "saleUnit" "SaleUnit" NOT NULL DEFAULT 'UNIT';

-- Un combo se vende de a uno: su precio es fijo POR COMBO, no por kilo de combo. Misma
-- familia de invariantes que `stock` (que un combo no tiene) y `compareAtPrice` (que
-- solo un combo tiene), pero esta la escribe también la base, porque un seed o un
-- script que entre por el costado no pasa por Zod. Como todos los CHECK del repo vive
-- solo acá: declararlo en schema.prisma generaría drift en `migrate diff`.
ALTER TABLE "Product" ADD CONSTRAINT "Product_combo_sale_unit_check"
    CHECK ("type" <> 'COMBO' OR "saleUnit" = 'UNIT');
