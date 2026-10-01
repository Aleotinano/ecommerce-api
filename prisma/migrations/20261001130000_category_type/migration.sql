-- Las categorías pasan a ser de un tipo de producto (PRODUCTO / COMBO): el filtro
-- de categorías de la lista de productos y el de la lista de combos dejan de
-- mostrar las mismas. Ver docs/servicios/dominio/Categorías.md.

-- AlterTable
ALTER TABLE "Categories" ADD COLUMN "type" "ProductType" NOT NULL DEFAULT 'PRODUCTO';

-- Backfill: el tipo se deduce de lo que la categoría YA contiene. Es COMBO la que
-- tiene combos y ningún producto; todo lo demás (vacías y mezcladas incluidas)
-- queda PRODUCTO, que es lo que eran hasta hoy. Una vacía que en la práctica es de
-- combos se corrige a mano desde el admin.
UPDATE "Categories" c SET "type" = 'COMBO'
WHERE EXISTS (SELECT 1 FROM "Product" p WHERE p."categoryId" = c.id AND p.type = 'COMBO')
  AND NOT EXISTS (SELECT 1 FROM "Product" p WHERE p."categoryId" = c.id AND p.type = 'PRODUCTO');

-- Un padre sin productos propios cuyas hijas son todas COMBO también lo es (las
-- "Promos" de punto-healthy). Un solo nivel: ningún catálogo cargado tiene más.
UPDATE "Categories" c SET "type" = 'COMBO'
WHERE c."type" = 'PRODUCTO'
  AND NOT EXISTS (SELECT 1 FROM "Product" p WHERE p."categoryId" = c.id)
  AND EXISTS (SELECT 1 FROM "Categories" h WHERE h."parentId" = c.id)
  AND NOT EXISTS (SELECT 1 FROM "Categories" h WHERE h."parentId" = c.id AND h."type" <> 'COMBO');
