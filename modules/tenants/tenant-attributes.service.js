import prisma from "../../shared/infra/prisma.js";
import { createError } from "../../shared/utils/error.js";
import { wrap, del, delPattern, tenantNs } from "../../shared/infra/cache.js";
import { normalizeAttributeLabel } from "./tenant-attributes.schema.js";

const TENANT_ATTRIBUTES_TTL = 600;

const ATTRIBUTE_SELECT = {
  key: true,
  label: true,
  type: true,
  position: true,
  _count: { select: { categories: true } },
};

const toAttribute = ({ _count, ...attribute }) => ({
  ...attribute,
  categoryCount: _count.categories,
});

function tenantAttributesKey(tenantId) {
  return `${tenantNs(tenantId)}:attrs`;
}

export async function invalidateAttributesCache(tenantId) {
  await del(tenantAttributesKey(tenantId));
  // El shape de filtros/opciones del storefront depende del catálogo.
  await delPattern(`${tenantNs(tenantId)}:prod:*`);
}

const MAX_TENANT_ATTRIBUTES = 12;

const normalizeLabel = (label) =>
  label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();

const keyFromLabel = (label) =>
  normalizeLabel(label)
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 30);

export async function ensureTenantAttributes(tx, { tenantId, newAttributes }) {
  if (!newAttributes?.length) return [];

  const existing = await tx.tenantAttribute.findMany({
    where: { tenantId },
    select: { key: true, label: true, position: true },
  });
  const byKey = new Map(existing.map((attribute) => [attribute.key, attribute]));
  const byLabel = new Map(existing.map((attribute) => [normalizeLabel(attribute.label), attribute]));
  let position = existing.reduce((max, attribute) => Math.max(max, attribute.position), -1);
  let count = existing.length;
  const keys = [];

  for (const attribute of newAttributes) {
    let key = keyFromLabel(attribute.label);
    if (!key) {
      throw createError(
        `"${attribute.label}" no sirve como nombre de atributo`,
        "INVALID_ATTRIBUTE_LABEL",
        400
      );
    }
    const sameKey = byKey.get(key);
    const found =
      byLabel.get(normalizeLabel(attribute.label)) ??
      (sameKey && keyFromLabel(sameKey.label) === key ? sameKey : undefined);
    if (found) {
      keys.push(found.key);
      continue;
    }
    if (count >= MAX_TENANT_ATTRIBUTES) {
      throw createError(
        `El comercio ya tiene ${MAX_TENANT_ATTRIBUTES} atributos`,
        "ATTRIBUTE_LIMIT",
        400
      );
    }
    // La key puede estar tomada por un atributo que después se renombró.
    const base = key.slice(0, 27);
    for (let suffix = 2; byKey.has(key); suffix++) key = `${base}-${suffix}`;
    position += 1;
    count += 1;
    const created = await tx.tenantAttribute.create({
      data: {
        tenantId,
        key,
        label: normalizeAttributeLabel(attribute.label),
        type: attribute.type ?? "TEXT",
        position,
      },
      select: { key: true, label: true, position: true },
    });
    byKey.set(created.key, created);
    byLabel.set(normalizeLabel(created.label), created);
    keys.push(created.key);
  }

  return keys;
}

export async function renameTenantAttributes(tx, { tenantId, labels }) {
  if (!labels?.length) return;

  const catalog = await tx.tenantAttribute.findMany({
    where: { tenantId },
    select: { id: true, key: true, label: true },
  });
  const next = new Map(labels.map(({ key, label }) => [key, label]));
  const seen = new Set();
  for (const attribute of catalog) {
    const label = next.get(attribute.key) ?? attribute.label;
    if (seen.has(normalizeLabel(label))) {
      throw createError(
        `Ya hay otro atributo que se llama "${label}"`,
        "DUPLICATE_ATTRIBUTE",
        400
      );
    }
    seen.add(normalizeLabel(label));
  }
  for (const attribute of catalog) {
    const label = next.get(attribute.key);
    if (label && label !== attribute.label) {
      await tx.tenantAttribute.update({ where: { id: attribute.id }, data: { label } });
    }
  }
}

/** Las keys que vienen se reparten, en ese orden, los lugares que ya ocupaban. */
export async function reorderTenantAttributes(tx, { tenantId, attributeOrder }) {
  if (!attributeOrder?.length) return;

  const catalog = await tx.tenantAttribute.findMany({
    where: { tenantId },
    select: { id: true, key: true, position: true },
    orderBy: [{ position: "asc" }, { id: "asc" }],
  });
  const byKey = new Map(catalog.map((attribute) => [attribute.key, attribute]));
  const moved = [...new Set(attributeOrder)].filter((key) => byKey.has(key));
  const pending = [...moved];
  const sorted = catalog.map((attribute) =>
    moved.includes(attribute.key) ? byKey.get(pending.shift()) : attribute
  );
  for (const [position, attribute] of sorted.entries()) {
    if (attribute.position !== position) {
      await tx.tenantAttribute.update({ where: { id: attribute.id }, data: { position } });
    }
  }
}

export const TenantAttributeModel = {
  async get({ tenantId }) {
    return wrap(tenantAttributesKey(tenantId), TENANT_ATTRIBUTES_TTL, async () => {
      const rows = await prisma.tenantAttribute.findMany({
        where: { tenantId },
        select: ATTRIBUTE_SELECT,
        orderBy: { position: "asc" },
      });
      return rows.map(toAttribute);
    });
  },

  async replace({ tenantId, attributes }) {
    const seen = new Set();
    for (const attribute of attributes) {
      if (seen.has(attribute.key)) {
        throw createError(
          `El atributo "${attribute.key}" está repetido`,
          "DUPLICATE_ATTRIBUTE",
          400
        );
      }
      seen.add(attribute.key);
    }

    const saved = await prisma.$transaction(async (tx) => {
      const existing = await tx.tenantAttribute.findMany({
        where: { tenantId },
        select: {
          id: true,
          key: true,
          label: true,
          type: true,
          categories: { select: { category: { select: { name: true } } } },
        },
      });
      const byKey = new Map(existing.map((attribute) => [attribute.key, attribute]));

      for (const attribute of existing) {
        if (seen.has(attribute.key)) continue;
        if (attribute.categories.length > 0) {
          throw createError(
            `"${attribute.label}" lo usan categorías: sacalo de ellas antes de quitarlo`,
            "ATTRIBUTE_IN_USE",
            409,
            {
              key: attribute.key,
              categories: attribute.categories.map((row) => row.category.name),
            }
          );
        }
      }

      for (const attribute of attributes) {
        const current = byKey.get(attribute.key);
        if (current && attribute.type && attribute.type !== current.type) {
          throw createError(
            `El tipo de "${current.label}" no se puede cambiar`,
            "ATTRIBUTE_TYPE_IMMUTABLE",
            400
          );
        }
      }

      const removed = existing.filter((attribute) => !seen.has(attribute.key));
      if (removed.length) {
        await tx.tenantAttribute.deleteMany({
          where: { tenantId, id: { in: removed.map((attribute) => attribute.id) } },
        });
        for (const { key } of removed) {
          await tx.$executeRaw`
            UPDATE "ProductVariant"
            SET "attributes" = "attributes" - ${key}::text,
                "hiddenAttributes" = "hiddenAttributes" - ${key}::text
            WHERE "tenantId" = ${tenantId}
              AND ("attributes" ? ${key}::text OR "hiddenAttributes" ? ${key}::text)`;
        }
      }

      for (const [position, attribute] of attributes.entries()) {
        const current = byKey.get(attribute.key);
        if (current) {
          await tx.tenantAttribute.update({
            where: { id: current.id },
            data: { label: normalizeAttributeLabel(attribute.label), position },
          });
        } else {
          await tx.tenantAttribute.create({
            data: {
              tenantId,
              key: attribute.key,
              label: normalizeAttributeLabel(attribute.label),
              type: attribute.type ?? "TEXT",
              position,
            },
          });
        }
      }

      const rows = await tx.tenantAttribute.findMany({
        where: { tenantId },
        select: ATTRIBUTE_SELECT,
        orderBy: { position: "asc" },
      });
      return rows.map(toAttribute);
    });

    await invalidateAttributesCache(tenantId);

    return saved;
  },

  /**
   * Valida y normaliza las `attributes` de una variante contra el catálogo del
   * tenant: toda key debe existir. El tono de un color lo resuelve `registerValues`.
   * Devuelve el objeto con las keys EN EL ORDEN del catálogo (`position`) — el orden
   * de inserción JSON queda estable y downstream (título de MercadoPago, vistas del
   * bot) puede usar `Object.values()` sin conocer el catálogo.
   */
  async validateAttributes({ tenantId, attributes, allowedKeys }) {
    const entries = Object.entries(attributes ?? {});
    if (!entries.length) return {};

    const catalog = await this.get({ tenantId });
    const byKey = new Map(catalog.map((attribute) => [attribute.key, attribute]));

    const cleaned = {};
    for (const [rawKey, rawValue] of entries) {
      const key = String(rawKey).trim().toLowerCase();
      const definition = byKey.get(key);
      if (!definition) {
        throw createError(
          `El atributo "${rawKey}" no está definido para esta tienda`,
          "UNKNOWN_ATTRIBUTE",
          400,
          { validKeys: catalog.map((attribute) => attribute.key) }
        );
      }

      if (allowedKeys && !allowedKeys.includes(key)) {
        throw createError(
          `"${definition.label}" no es un atributo de la categoría de este producto`,
          "ATTRIBUTE_NOT_IN_CATEGORY",
          400,
          { validKeys: allowedKeys }
        );
      }

      const value = String(rawValue).trim();
      if (!value) {
        throw createError(
          `El atributo "${definition.label}" no puede estar vacío`,
          "INVALID_ATTRIBUTE_VALUE",
          400
        );
      }

      cleaned[key] = value;
    }

    const normalized = {};
    for (const attribute of catalog) {
      if (cleaned[attribute.key] !== undefined) {
        normalized[attribute.key] = cleaned[attribute.key];
      }
    }
    return normalized;
  },
};
