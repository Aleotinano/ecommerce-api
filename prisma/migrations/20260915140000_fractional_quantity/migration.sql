-- La cantidad de una línea de venta pasa a admitir decimales, y el enum de unidades se
-- queda con UNA canónica por dimensión.
--
-- La migración anterior (`20260915120000_product_sale_unit`) dejó una arruga: `KG` y
-- `GRAM` son la misma dimensión, así que el mismo peso se podía escribir de dos formas
-- —"1500 g" o "1,5 kg"— y con `quantity` entero el sistema solo podía representar una.
-- Elegir cuál era una decisión sin respuesta buena: en `KG` no se podía vender medio
-- kilo, y en `GRAM` el precio quedaba "$24 el gramo" y el carrito sumaba de a 1 gramo.
--
-- La salida no es convertir entre unidades —eso deja una tabla de factores en cada
-- consumidor y multiplica los caminos— sino poner los decimales donde corresponden: en
-- la cantidad. Medio kilo es `0.5` con `KG`. Se van `GRAM`, `MILLILITER` y `CENTIMETER`,
-- que no eran otra unidad sino la misma escrita más chica.
--
-- Solo las unidades que se MIDEN (KG, LITER, METER) admiten decimales; las que se
-- CUENTAN (UNIT, DOZEN, PACK, PORTION) siguen exigiendo entero. Eso no lo puede cuidar
-- la base —depende del producto de cada línea, no de la columna— así que lo valida el
-- service (`CONTINUOUS_SALE_UNITS` en helpers/sale-unit.js).
--
-- Sin backfill: `Int` -> `double precision` es una ampliación lossless, y ninguna fila
-- usa las tres unidades que se eliminan (todo el catálogo está en UNIT).

-- AlterEnum
-- Postgres no soporta DROP VALUE, así que se recrea el tipo y se migra la columna con
-- USING, igual que en `20260710123000_product_types_collapse_contract`. El CASE mapea las
-- tres unidades que se van a su canónica por si alguna fila las tuviera; hoy no hay
-- ninguna.
--
-- Hay DOS cosas que soltar antes del swap y reponer después, y las dos por el mismo
-- motivo: guardan un literal del tipo, que el RENAME deja apuntando al tipo viejo.
--   - el DEFAULT 'UNIT' de la columna;
--   - el CHECK `Product_combo_sale_unit_check` (migración 20260915120000), cuya
--     expresión compara contra 'UNIT'. Sin soltarlo, el ALTER COLUMN falla con
--     "el operador no existe: SaleUnit = SaleUnit_old".
ALTER TABLE "Product" DROP CONSTRAINT "Product_combo_sale_unit_check";
ALTER TABLE "Product" ALTER COLUMN "saleUnit" DROP DEFAULT;
ALTER TYPE "SaleUnit" RENAME TO "SaleUnit_old";
CREATE TYPE "SaleUnit" AS ENUM ('UNIT', 'DOZEN', 'PACK', 'PORTION', 'KG', 'LITER', 'METER');
ALTER TABLE "Product" ALTER COLUMN "saleUnit" TYPE "SaleUnit"
  USING (
    CASE "saleUnit"::text
      WHEN 'GRAM' THEN 'KG'
      WHEN 'MILLILITER' THEN 'LITER'
      WHEN 'CENTIMETER' THEN 'METER'
      ELSE "saleUnit"::text
    END
  )::"SaleUnit";
ALTER TABLE "Product" ALTER COLUMN "saleUnit" SET DEFAULT 'UNIT';
DROP TYPE "SaleUnit_old";

-- Vuelve tal cual estaba, ahora contra el tipo nuevo. Un combo se sigue vendiendo de a
-- uno: su precio es fijo POR COMBO, no por kilo de combo.
ALTER TABLE "Product" ADD CONSTRAINT "Product_combo_sale_unit_check"
    CHECK ("type" <> 'COMBO' OR "saleUnit" = 'UNIT');

-- AlterTable
-- Las tres cantidades del dominio. No hay CHECK ni índice sobre ninguna (verificado
-- sobre las 70 migraciones anteriores), así que el cambio de tipo es todo lo que hay.
ALTER TABLE "CartItem" ALTER COLUMN "quantity" SET DATA TYPE DOUBLE PRECISION;
ALTER TABLE "OrderItem" ALTER COLUMN "quantity" SET DATA TYPE DOUBLE PRECISION;
ALTER TABLE "ProductVariant" ALTER COLUMN "stock" SET DATA TYPE DOUBLE PRECISION;
