/**
 * Imágenes PÚBLICAS de catálogo (productos, categorías, variantes, logo del tenant,
 * sugerencias). Para los archivos privados —comprobantes— está `lib/storage/`.
 *
 * Las tres funciones reciben `tenantId` porque cada cliente puede tener su propia
 * cuenta de Cloudinary: las credenciales se resuelven por tenant en runtime y se
 * pasan en las opciones de cada llamada al SDK (ver shared/storage/credentials.js).
 */
import fs from "node:fs/promises";
import path from "node:path";

import { DEFAULTS } from "../../config.js";
import cloudinary, {
  ENV_CREDENTIALS,
  credentialsFor,
  isEnvAccount,
  platformAccountConfigured,
} from "./credentials.js";
import { uploadError } from "./upload-error.js";

export async function removeLocalFile(filePath) {
  if (!filePath) return;

  try {
    await fs.unlink(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
}

export async function uploadImageToCloudinary(
  filePath,
  { tenantId, entity, isOptional = true }
) {
  const credentials = await credentialsFor(tenantId);

  try {
    const result = await cloudinary.uploader.upload(filePath, {
      ...credentials,
      // La carpeta NO lleva el tenant: el aislamiento entre clientes es la CUENTA,
      // no la carpeta. (En `lib/storage/` sí va, porque ahí lo que se separa son
      // archivos privados dentro de una misma cuenta.)
      folder: path.posix.join(DEFAULTS.CLOUDINARY_FOLDER, entity),
      resource_type: "image",
      use_filename: true,
      unique_filename: true,
    });

    return {
      img: result.secure_url,
      imgPublicId: result.public_id,
    };
  } catch (err) {
    throw uploadError(err, {
      tenantId,
      cloudName: credentials.cloud_name,
      message: isOptional
        ? "No pudimos subir la imagen. Probá de nuevo más tarde o guardá sin imagen."
        : "No pudimos subir la imagen. Probá de nuevo más tarde.",
      rejectedMessage: "No pudimos usar esa imagen. Probá con otra.",
    });
  } finally {
    await removeLocalFile(filePath);
  }
}

/**
 * Borra una imagen de catálogo.
 *
 * **El reintento contra la cuenta global no es defensivo, es el caso normal.** Los
 * assets que un tenant subió ANTES de cargar su propia cuenta de Cloudinary se
 * quedaron en la global y no se migran (decisión de producto). Borrarlos contra la
 * cuenta del tenant devuelve `not found` **sin lanzar**, así que sin este reintento
 * cada imagen vieja que alguien borra desde el panel queda huérfana para siempre en
 * la cuenta compartida — pagándola nosotros y sin nadie que se entere.
 *
 * Si la plataforma no tiene cuenta configurada no hay contra qué reintentar, y no
 * hace falta: sin cuenta de plataforma nunca hubo assets viejos ahí.
 */
export async function deleteCloudinaryImage(imgPublicId, { tenantId } = {}) {
  if (!imgPublicId) return;

  const credentials = await credentialsFor(tenantId);
  const result = await destroyImage(imgPublicId, credentials);

  const puedeHaberQuedadoEnLaCuentaDeLaPlataforma =
    platformAccountConfigured() && !isEnvAccount(credentials);

  if (result?.result !== "ok" && puedeHaberQuedadoEnLaCuentaDeLaPlataforma) {
    await destroyImage(imgPublicId, ENV_CREDENTIALS);
  }
}

function destroyImage(imgPublicId, credentials) {
  return cloudinary.uploader.destroy(imgPublicId, {
    ...credentials,
    resource_type: "image",
    invalidate: true,
  });
}
