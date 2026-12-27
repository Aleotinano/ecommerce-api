-- CreateTable
CREATE TABLE "CategoryAttributeValue" (
    "id" SERIAL NOT NULL,
    "categoryId" INTEGER NOT NULL,
    "attributeId" INTEGER NOT NULL,
    "value" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CategoryAttributeValue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CategoryAttributeValue_attributeId_idx" ON "CategoryAttributeValue"("attributeId");

-- CreateIndex
CREATE UNIQUE INDEX "CategoryAttributeValue_categoryId_attributeId_value_key" ON "CategoryAttributeValue"("categoryId", "attributeId", "value");

-- AddForeignKey
ALTER TABLE "CategoryAttributeValue" ADD CONSTRAINT "CategoryAttributeValue_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Categories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CategoryAttributeValue" ADD CONSTRAINT "CategoryAttributeValue_attributeId_fkey" FOREIGN KEY ("attributeId") REFERENCES "TenantAttribute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Las listas arrancan con los valores que ya usan las variantes. Cada valor va a la
-- categoría que define el atributo: la más alta de la cadena de madres que lo tenga.
WITH RECURSIVE chain AS (
    SELECT c."id" AS "leafId", c."id" AS "categoryId", c."parentId", 0 AS "depth"
    FROM "Categories" c
    UNION ALL
    SELECT chain."leafId", p."id", p."parentId", chain."depth" + 1
    FROM chain
    JOIN "Categories" p ON p."id" = chain."parentId"
    WHERE chain."depth" < 20
),
owner AS (
    SELECT DISTINCT ON (chain."leafId", ca."attributeId")
        chain."leafId", ca."attributeId", chain."categoryId"
    FROM chain
    JOIN "CategoryAttribute" ca ON ca."categoryId" = chain."categoryId"
    ORDER BY chain."leafId", ca."attributeId", chain."depth" DESC
)
INSERT INTO "CategoryAttributeValue" ("categoryId", "attributeId", "value", "position")
SELECT
    owner."categoryId",
    ta."id",
    kv."value",
    ROW_NUMBER() OVER (PARTITION BY owner."categoryId", ta."id" ORDER BY MIN(v."id")) - 1
FROM "ProductVariant" v
JOIN "Product" p ON p."id" = v."productId"
CROSS JOIN LATERAL jsonb_each_text(v."attributes") AS kv("key", "value")
JOIN "TenantAttribute" ta ON ta."tenantId" = v."tenantId" AND ta."key" = kv."key"
JOIN owner ON owner."leafId" = p."categoryId" AND owner."attributeId" = ta."id"
GROUP BY owner."categoryId", ta."id", kv."value";
