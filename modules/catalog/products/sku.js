const BASE36_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const SKIP_WORDS = new Set([
  "de",
  "del",
  "la",
  "el",
  "los",
  "las",
  "y",
  "e",
  "a",
]);

function randomBase36(length) {
  return Array.from(
    { length },
    () => BASE36_CHARS[Math.floor(Math.random() * BASE36_CHARS.length)]
  ).join("");
}

function extractInitials(name) {
  const initials = name
    .trim()
    .split(/\s+/)
    .filter((word) => !SKIP_WORDS.has(word.toLowerCase()) && word.length > 0)
    .map((word) => word[0].toUpperCase())
    .slice(0, 4)
    .join("");

  return initials.length >= 2 ? initials : (initials + "X").slice(0, 2);
}

function generateSku({ productName, suffixLength = 4 }) {
  const initials = extractInitials(productName);
  const suffix = randomBase36(suffixLength);
  return `${initials}-${suffix}`;
}

// Genera un SKU único por tenant reintentando contra `productVariant.findUnique`
// (y contra `reservedSkus`, para no chocar dentro del mismo batch antes de que la
// fila exista en DB). Compartido por modules/catalog/products/products.service.js y modules/catalog/products/variants.service.js —
// antes estaba duplicado en ambos.
export async function generateUniqueVariantSku({
  prisma,
  tenantId,
  productName,
  reservedSkus = new Set(),
}) {
  let sku;

  do {
    sku = generateSku({ productName });
  } while (
    reservedSkus.has(sku) ||
    (await prisma.productVariant.findUnique({
      where: { tenantId_sku: { tenantId, sku } },
      select: { id: true },
    }))
  );

  reservedSkus.add(sku);
  return sku;
}
