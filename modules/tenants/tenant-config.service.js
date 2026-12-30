import prisma from "../../shared/infra/prisma.js";
// `Prisma` (el namespace, no el client) trae `DbNull`. Ver JSON_NULLABLE_FIELDS.
import { Prisma } from "../../generated/prisma/index.js";
import { createError } from "../../shared/utils/error.js";
import {
  uploadImageToCloudinary,
  deleteCloudinaryImage,
} from "../../shared/storage/images.js";
import { wrap, del, tenantNs } from "../../shared/infra/cache.js";
import { invalidateProductsCache } from "../catalog/products/lib/cache.js";
import { logger } from "../../shared/infra/logger.js";
import { assertEncryptionKey, encryptSecret } from "../../shared/infra/crypto.js";
import {
  invalidateCredentials,
  verifyCredentials,
} from "../../shared/storage/credentials.js";
import { verifyAccessToken } from "../../shared/infra/mercadopago-account.js";
import { missingToCharge } from "../shipping/lib/pricing.js";
import {
  CLOUDINARY_CREDENTIAL_FIELDS,
  READONLY_TENANT_CONFIG_FIELDS,
  SECRET_TENANT_CONFIG_FIELDS,
  UPDATABLE_TENANT_CONFIG_FIELDS,
} from "./tenant-config.schema.js";

const TENANT_CONFIG_TTL = 600;

/** Campos `Json?` del modelo: necesitan `Prisma.DbNull` para vaciarse de verdad. */
const JSON_NULLABLE_FIELDS = ["themeSections", "orderSlaTargets", "cashShiftStarts"];

// Proyección pública de la config, derivada del schema Zod para que un campo nuevo
// aparezca en las respuestas sin tocar cada `select` a mano (evita el bug de
// "persiste pero no se refleja"). Se excluyen los campos de
// SECRET_TENANT_CONFIG_FIELDS (secretos que no salen nunca) y se agregan campos de
// solo-display no actualizables (logoUrl) más los de flujo de venta, que el tenant
// lee pero no escribe: el storefront necesita saber qué métodos de pago pintar
// aunque no pueda cambiarlos.
const TENANT_CONFIG_PUBLIC_SELECT = {
  id: true,
  logoUrl: true,
  // Lo escribe el server al validar el token, no el panel: es la forma de saber si
  // hay cuenta de MP conectada sin devolver el token.
  mercadoPagoUserId: true,
  // Solo con la cuenta conectada por OAuth: el panel puede avisar si la
  // renovación falla antes de que venza.
  mercadoPagoTokenExpiresAt: true,
  ...Object.fromEntries(
    [...UPDATABLE_TENANT_CONFIG_FIELDS, ...READONLY_TENANT_CONFIG_FIELDS]
      .filter((field) => !SECRET_TENANT_CONFIG_FIELDS.includes(field))
      .map((field) => [field, true])
  ),
};

// Lo que la tienda pública necesita para pintarse y armar el checkout. Va aparte de
// la proyección del panel porque `/store/config` no pide login: lo operativo (caja,
// SLA, cuentas conectadas, origen del envío) no tiene por qué salir a la calle.
// Una lista explícita y no derivada: un campo nuevo de config es interno hasta que
// alguien decida que la tienda lo necesita.
const STOREFRONT_FIELDS = [
  "logoUrl",
  "storeName",
  "storeDescription",
  "storeTagline",
  "contactEmail",
  "contactPhone",
  "contactAddress",
  "socialInstagram",
  "socialTiktok",
  "socialFacebook",
  "socialTwitter",
  "socialYoutube",
  "socialPinterest",
  "socialWhatsapp",
  "seoTitle",
  "seoDescription",
  "shippingPolicy",
  "returnsPolicy",
  "privacyPolicy",
  "currency",
  "locale",
  "themeAccent",
  "themeRadius",
  "themeFontDisplay",
  "themeFontBody",
  "themeWeightDisplay",
  "themeWeightBody",
  "themeDensity",
  "themeSections",
  "customerPhoneMode",
  "customerPhoneCountry",
  "customerPhoneArea",
  "showOutOfStock",
  "storeMode",
  "paymentMethodsEnabled",
  "fulfillmentMethodsEnabled",
  "depositEnabled",
  "depositPercentage",
  "deliveryPricingEnabled",
  "deliveryFreeFrom",
  "prepTimeValue",
  "prepTimeUnit",
  "workDays",
];

const DELIVERY_REQUIREMENTS = [
  "deliveryPricingEnabled",
  "deliveryOriginLat",
  "deliveryOriginLng",
  "deliveryBasePrice",
  "deliveryMaxKm",
];

/**
 * Con el cobro de envío prendido tiene que haber local, precio y dónde entregar: vale al
 * prenderlo y al borrar cualquiera de los tres. Los CHECK de la base cuidan los dos
 * primeros, pero salen como un 500 que no dice qué falta.
 *
 * @returns {Promise<object>} esos campos como van a quedar.
 */
async function assertCanChargeDelivery(tenantId, data) {
  const [current, deliveryZones] = await Promise.all([
    prisma.tenantConfig.findUnique({
      where: { tenantId },
      select: Object.fromEntries(DELIVERY_REQUIREMENTS.map((field) => [field, true])),
    }),
    prisma.deliveryZone.count({ where: { tenantId, delivers: true } }),
  ]);
  const next = { ...current, ...data };
  if (!next.deliveryPricingEnabled) return next;

  const missing = missingToCharge(next, deliveryZones);
  if (missing.length === 0) return next;

  throw createError(
    "Para cobrar el envío hacen falta el local en el mapa, el precio y dónde entregás",
    "DELIVERY_NOT_READY",
    409,
    { missing }
  );
}

/**
 * `assertEncryptionKey` lanza un `Error` pelado —sin `statusCode`— y eso sale como un 500
 * genérico que en producción el errorHandler enmascara. Acá se traduce a un error con
 * código propio: la causa es una variable de entorno faltante en el deploy, y quien lee
 * la respuesta no tiene otra forma de enterarse.
 */
function assertEncryptionKeyOrThrow() {
  try {
    assertEncryptionKey();
  } catch (error) {
    throw createError(
      `No se pueden guardar secretos: ${error.message}`,
      "SECRET_ENC_KEY_MISSING",
      500
    );
  }
}

/**
 * Valida el token de Mercado Pago contra MP y devuelve el id de la cuenta, que se
 * guarda junto al token (null = desconectar). Va antes de persistir por lo mismo
 * que las credenciales de Cloudinary: un token equivocado guardado no falla en
 * ningún lado, solo deja la bandeja de movimientos vacía para siempre.
 */
async function resolveMercadoPagoAccount(accessToken) {
  if (accessToken === null) return null;

  assertEncryptionKeyOrThrow();

  const check = await verifyAccessToken(accessToken);
  if (check.ok) return check.userId;

  if (check.testUser) {
    throw createError(
      "Ese token es de un usuario de PRUEBA de Mercado Pago, que no ve la plata real. Entrá al panel de developers con la cuenta que recibe las transferencias y copiá su Access Token de producción",
      "MERCADOPAGO_TEST_ACCOUNT",
      400
    );
  }

  if (check.rejected) {
    throw createError(
      "Mercado Pago rechazó ese token. Tiene que ser el Access Token de producción (no la Public Key, que también empieza con APP_USR-)",
      "MERCADOPAGO_TOKEN_INVALID",
      400,
      { status: check.status }
    );
  }

  throw createError(
    "No se pudo validar el token: Mercado Pago no respondió. Reintentá, y si sigue, revisá la salida a internet del server",
    "MERCADOPAGO_UNREACHABLE",
    502,
    { reason: check.reason }
  );
}

function tenantConfigKey(tenantId) {
  return `${tenantNs(tenantId)}:config`;
}

export async function invalidateTenantConfigCache(tenantId) {
  await del(tenantConfigKey(tenantId));
}

export const TenantConfigModel = {
  async get({ tenantId }) {
    const key = tenantConfigKey(tenantId);
    return wrap(key, TENANT_CONFIG_TTL, async () => {
      const config = await prisma.tenantConfig.findUnique({
        where: { tenantId },
        select: TENANT_CONFIG_PUBLIC_SELECT,
      });

      if (!config) {
        throw createError(
          "Configuración del tenant no encontrada",
          "TENANT_CONFIG_NOT_FOUND",
          404
        );
      }

      return config;
    });
  },

  async getStorefront({ tenantId }) {
    const config = await this.get({ tenantId });
    return {
      ...Object.fromEntries(STOREFRONT_FIELDS.map((field) => [field, config[field]])),
      // El id de la cuenta no sale a la calle: la tienda solo necesita saber si
      // ofrecer el botón de pagar online.
      mercadoPagoCheckout: Boolean(config.mercadoPagoUserId && config.mercadoPagoCheckoutEnabled),
    };
  },

  async update({ tenantId, data }) {
    // Credenciales de Cloudinary: se validan contra el proveedor ANTES de
    // guardarlas. Un `api_secret` mal pegado sin esto no se descubre hasta que
    // alguien sube una imagen y falla, con la config ya persistida. El schema
    // garantiza que vienen las tres o ninguna.
    if (data.cloudinaryCloudName != null) {
      // Antes de salir a la red: sin clave de cifrado no vamos a poder guardarlas de
      // todos modos, y descubrirlo después del ping cuesta un round-trip y sale como un
      // 500 sin explicación (en producción el errorHandler lo enmascara).
      assertEncryptionKeyOrThrow();

      const check = await verifyCredentials({
        cloudName: data.cloudinaryCloudName,
        apiKey: data.cloudinaryApiKey,
        apiSecret: data.cloudinaryApiSecret,
      });

      // "Cloudinary dijo que no" y "no pudimos preguntarle" no son el mismo error, y
      // hasta acá los dos salían como 400 "revisá las credenciales". Con el server sin
      // salida a internet, eso manda a revisar lo único que no está roto: el que carga
      // la cuenta se pone a repegar un API secret correcto por tiempo indefinido.
      if (!check.ok) {
        if (check.rejected) {
          throw createError(
            "Cloudinary rechazó esas credenciales: revisá cloud name, API key y API secret",
            "CLOUDINARY_CREDENTIALS_INVALID",
            400,
            { status: check.status, reason: check.reason }
          );
        }

        throw createError(
          "No se pudieron validar las credenciales: Cloudinary no respondió. Puede no ser problema de las credenciales — reintentá, y si sigue, revisá la salida a internet del server",
          "CLOUDINARY_UNREACHABLE",
          502,
          { reason: check.reason }
        );
      }
    }

    if (data.mercadoPagoAccessToken !== undefined) {
      data = {
        ...data,
        mercadoPagoUserId: await resolveMercadoPagoAccount(data.mercadoPagoAccessToken),
        // Un token pegado a mano no vence, y desconectar borra todo: en los dos
        // casos lo que hubiera del OAuth ya no corresponde a este token.
        mercadoPagoRefreshToken: null,
        mercadoPagoTokenExpiresAt: null,
        ...(data.mercadoPagoAccessToken === null && { mercadoPagoCheckoutEnabled: false }),
      };
    }

    if (data.mercadoPagoCheckoutEnabled && data.mercadoPagoUserId === undefined) {
      const current = await prisma.tenantConfig.findUnique({
        where: { tenantId },
        select: { mercadoPagoUserId: true },
      });
      if (!current?.mercadoPagoUserId) {
        throw createError(
          "Conectá una cuenta de Mercado Pago antes de activar el cobro online",
          "MERCADOPAGO_ACCOUNT_NOT_CONNECTED",
          409
        );
      }
    }

    // En el upsert, Postgres valida los CHECK también contra la fila del `create`, aunque
    // el comercio ya exista: prender el cobro solo, con el local ya guardado, daba 500.
    const delivery = DELIVERY_REQUIREMENTS.some((field) => data[field] !== undefined)
      ? await assertCanChargeDelivery(tenantId, data)
      : {};

    // Los secretos se cifran en reposo (AES-256-GCM). null se guarda tal cual
    // (desconectar -> se usa el token / la cuenta global de env).
    for (const field of SECRET_TENANT_CONFIG_FIELDS) {
      if (data[field] != null) {
        data = { ...data, [field]: encryptSecret(data[field]) };
      }
    }

    // En un campo Json?, Prisma interpreta `null` como el VALOR JSON null, no
    // como SQL NULL. Eso dejaba la columna con 'null'::jsonb, que no es un objeto
    // y viola el CHECK `TenantConfig_theme_sections_object_check`: limpiar todos
    // los overrides desde el panel devolvía 500. `DbNull` es el que vacía de
    // verdad la columna. Si se agregan más campos Json?, van en esta lista.
    for (const field of JSON_NULLABLE_FIELDS) {
      if (field in data && data[field] === null) {
        data = { ...data, [field]: Prisma.DbNull };
      }
    }

    const config = await prisma.tenantConfig.upsert({
      where: { tenantId },
      update: data,
      create: {
        tenantId,
        ...delivery,
        ...data,
      },
      select: TENANT_CONFIG_PUBLIC_SELECT,
    });

    await invalidateTenantConfigCache(tenantId);
    if ("showOutOfStock" in data) await invalidateProductsCache(tenantId);
    // Las credenciales de Cloudinary se cachean en memoria (shared/storage/credentials.js): sin
    // esto, la subida siguiente seguiría yendo a la cuenta vieja hasta que venciera
    // el TTL.
    if (CLOUDINARY_CREDENTIAL_FIELDS.some((field) => field in data)) {
      invalidateCredentials(tenantId);
    }

    return config;
  },

  async uploadLogo({ tenantId, filePath }) {
    const uploadedImage = await uploadImageToCloudinary(filePath, {
      tenantId,
      entity: "tenant-logos",
      isOptional: false,
    });

    const currentConfig = await prisma.tenantConfig.findUnique({
      where: { tenantId },
      select: { logoPublicId: true },
    });

    if (currentConfig?.logoPublicId) {
      try {
        await deleteCloudinaryImage(currentConfig.logoPublicId, { tenantId });
      } catch (error) {
        logger.warn(
          { err: error, tenantId },
          "No se pudo borrar el logo anterior de Cloudinary"
        );
      }
    }

    const config = await prisma.tenantConfig.upsert({
      where: { tenantId },
      update: {
        logoUrl: uploadedImage.img,
        logoPublicId: uploadedImage.imgPublicId,
      },
      create: {
        tenantId,
        logoUrl: uploadedImage.img,
        logoPublicId: uploadedImage.imgPublicId,
      },
      select: {
        id: true,
        logoUrl: true,
        storeName: true,
      },
    });

    await invalidateTenantConfigCache(tenantId);
    return config;
  },

  async deleteLogo({ tenantId }) {
    const config = await prisma.tenantConfig.findUnique({
      where: { tenantId },
      select: { logoPublicId: true },
    });

    if (!config || !config.logoPublicId) {
      throw createError(
        "El tenant no tiene logo para borrar",
        "NO_LOGO_TO_DELETE",
        404
      );
    }

    try {
      await deleteCloudinaryImage(config.logoPublicId, { tenantId });
    } catch (error) {
      throw createError(
        `Error al borrar imagen de Cloudinary: ${error.message}`,
        "CLOUDINARY_DELETE_ERROR",
        500
      );
    }

    const updatedConfig = await prisma.tenantConfig.update({
      where: { tenantId },
      data: {
        logoUrl: null,
        logoPublicId: null,
      },
      select: {
        id: true,
        logoUrl: true,
        storeName: true,
      },
    });

    await invalidateTenantConfigCache(tenantId);
    return updatedConfig;
  },
};
