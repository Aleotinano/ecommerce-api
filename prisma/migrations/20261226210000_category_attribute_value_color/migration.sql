-- AlterTable
ALTER TABLE "CategoryAttributeValue" ADD COLUMN "color" TEXT;

-- Hasta acá el valor de un atributo de color era su código. Pasa a ser su nombre, y el
-- código queda como tono. Un código que no está en esta lista sigue siendo el valor.
UPDATE "CategoryAttributeValue" cav
SET "color" = CASE
    WHEN length(cav."value") = 4 THEN lower(
        '#' || repeat(substr(cav."value", 2, 1), 2)
            || repeat(substr(cav."value", 3, 1), 2)
            || repeat(substr(cav."value", 4, 1), 2))
    ELSE lower(cav."value") END
FROM "TenantAttribute" ta
WHERE ta."id" = cav."attributeId"
  AND ta."type" = 'COLOR'
  AND cav."value" ~ '^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$';

CREATE TEMP TABLE "ColorRename" AS
WITH names ("hex", "name") AS (
    VALUES
        ('#ef4444', 'Rojo'), ('#3b82f6', 'Azul'), ('#7dd3fc', 'Celeste'), ('#22c55e', 'Verde'),
        ('#111827', 'Negro'), ('#f9fafb', 'Blanco'), ('#9ca3af', 'Gris'), ('#eab308', 'Amarillo'),
        ('#f97316', 'Naranja'), ('#ec4899', 'Rosa'), ('#8b5cf6', 'Violeta'), ('#92400e', 'Marrón'),
        ('#e7d8c0', 'Beige'), ('#000000', 'Negro'), ('#ffffff', 'Blanco'), ('#808080', 'Gris')
),
ranked AS (
    SELECT cav."id", cav."categoryId", cav."attributeId", cav."value" AS "from", names."name" AS "to",
        ROW_NUMBER() OVER (
            PARTITION BY cav."categoryId", cav."attributeId", names."name"
            ORDER BY cav."position", cav."id"
        ) AS "turn"
    FROM "CategoryAttributeValue" cav
    JOIN names ON names."hex" = cav."color"
)
SELECT ranked."id", ranked."categoryId", ranked."attributeId", ta."key", ranked."from", ranked."to"
FROM ranked
JOIN "TenantAttribute" ta ON ta."id" = ranked."attributeId"
WHERE ranked."turn" = 1;

UPDATE "CategoryAttributeValue" cav
SET "value" = r."to"
FROM "ColorRename" r
WHERE r."id" = cav."id";

-- La categoría que define el atributo es la más alta de la cadena de madres que lo tiene.
CREATE TEMP TABLE "ColorOwner" AS
WITH RECURSIVE chain AS (
    SELECT c."id" AS "leafId", c."id" AS "categoryId", c."parentId", 0 AS "depth"
    FROM "Categories" c
    UNION ALL
    SELECT chain."leafId", p."id", p."parentId", chain."depth" + 1
    FROM chain
    JOIN "Categories" p ON p."id" = chain."parentId"
    WHERE chain."depth" < 20
)
SELECT DISTINCT ON (chain."leafId", ca."attributeId")
    chain."leafId", ca."attributeId", chain."categoryId"
FROM chain
JOIN "CategoryAttribute" ca ON ca."categoryId" = chain."categoryId"
ORDER BY chain."leafId", ca."attributeId", chain."depth" DESC;

-- Un producto puede tener dos atributos de color: se arma un solo reemplazo por variante.
UPDATE "ProductVariant" v
SET "attributes" = v."attributes" || patch."values"
FROM (
    SELECT pv."id", jsonb_object_agg(r."key", r."to") AS "values"
    FROM "ProductVariant" pv
    JOIN "Product" p ON p."id" = pv."productId"
    JOIN "ColorOwner" o ON o."leafId" = p."categoryId"
    JOIN "ColorRename" r ON r."categoryId" = o."categoryId" AND r."attributeId" = o."attributeId"
        AND pv."attributes" ->> r."key" = r."from"
    GROUP BY pv."id"
) patch
WHERE patch."id" = v."id";

UPDATE "ComboAllowedProduct" cap
SET "allowedAttributes" = cap."allowedAttributes" || patch."values"
FROM (
    SELECT fixed."id", jsonb_object_agg(fixed."key", fixed."next") AS "values"
    FROM (
        SELECT rule."id", ta."key",
            CASE jsonb_typeof(rule."allowedAttributes" -> ta."key")
                WHEN 'array' THEN (
                    SELECT jsonb_agg(COALESCE(to_jsonb(r."to"), item."value") ORDER BY item."turn")
                    FROM jsonb_array_elements(
                        CASE jsonb_typeof(rule."allowedAttributes" -> ta."key")
                            WHEN 'array' THEN rule."allowedAttributes" -> ta."key"
                            ELSE '[]'::jsonb END
                    ) WITH ORDINALITY AS item("value", "turn")
                    LEFT JOIN "ColorRename" r ON r."categoryId" = o."categoryId"
                        AND r."attributeId" = o."attributeId"
                        AND r."from" = item."value" #>> '{}'
                )
                ELSE COALESCE(
                    (SELECT to_jsonb(r."to") FROM "ColorRename" r
                     WHERE r."categoryId" = o."categoryId" AND r."attributeId" = o."attributeId"
                       AND r."from" = rule."allowedAttributes" ->> ta."key"),
                    rule."allowedAttributes" -> ta."key")
            END AS "next"
        FROM "ComboAllowedProduct" rule
        JOIN "Product" p ON p."id" = rule."allowedProductId"
        JOIN "ColorOwner" o ON o."leafId" = p."categoryId"
        JOIN "TenantAttribute" ta ON ta."id" = o."attributeId" AND ta."type" = 'COLOR'
        WHERE jsonb_typeof(rule."allowedAttributes") = 'object'
          AND rule."allowedAttributes" ? ta."key"
    ) fixed
    WHERE fixed."next" IS NOT NULL
    GROUP BY fixed."id"
) patch
WHERE patch."id" = cap."id";

DROP TABLE "ColorRename";
DROP TABLE "ColorOwner";
