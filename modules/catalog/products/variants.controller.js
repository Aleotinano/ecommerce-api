import { VariantModel } from "./variants.service.js";
import {
  deleteCloudinaryImage,
  uploadImageToCloudinary,
} from "../../../shared/storage/images.js";
import {
  cleanupUploadedImage,
  getUploadedImageFile,
} from "../../../shared/middleware/upload.js";

const VARIANT_IMAGE_ENTITY = "variants";

export class VariantController {
  static async getAll(req, res, next) {
    try {
      const { productId } = req.params;
      const variants = await VariantModel.getVariants({
        tenantId: req.tenantId,
        productId,
      });
      return res.json({ variants });
    } catch (error) {
      next(error);
    }
  }

  static async getAllForTenant(req, res, next) {
    try {
      const { productId, name, limit, offset } = req.search;
      const variants = await VariantModel.getAllForTenant({
        tenantId: req.tenantId,
        productId,
        name,
        limit,
        offset,
      });
      return res.json({ variants });
    } catch (error) {
      next(error);
    }
  }

  static async create(req, res, next) {
    const uploadedFile = getUploadedImageFile(req);
    let uploadedImage;

    try {
      const { productId } = req.params;
      const { attributes, colors, price, stock, img, isActive } = req.body;

      if (uploadedFile) {
        uploadedImage = await uploadImageToCloudinary(uploadedFile.path, {
          tenantId: req.tenantId,
          entity: VARIANT_IMAGE_ENTITY,
        });
      }

      const variant = await VariantModel.createVariant({
        tenantId: req.tenantId,
        productId,
        attributes,
        colors,
        price,
        stock,
        img: uploadedImage?.img ?? img,
        imgPublicId: uploadedImage?.imgPublicId ?? null,
        isActive,
      });

      return res.status(201).json({ message: "Variante creada", variant });
    } catch (error) {
      if (uploadedImage?.imgPublicId) {
        await deleteCloudinaryImage(uploadedImage.imgPublicId, {
          tenantId: req.tenantId,
        }).catch(() => {});
      }
      next(error);
    } finally {
      await cleanupUploadedImage(req).catch(() => {});
    }
  }

  static async edit(req, res, next) {
    const uploadedFile = getUploadedImageFile(req);
    let uploadedImage;

    try {
      const { productId, id: variantId } = req.params;
      const existing = await VariantModel.getByIdForManagement({
        tenantId: req.tenantId,
        productId,
        variantId,
      });
      const { attributes, colors, price, stock, img, isActive } = req.body;

      const imageData = {};
      let shouldDeletePreviousImage = false;

      if (uploadedFile) {
        uploadedImage = await uploadImageToCloudinary(uploadedFile.path, {
          tenantId: req.tenantId,
          entity: VARIANT_IMAGE_ENTITY,
        });
        imageData.img = uploadedImage.img;
        imageData.imgPublicId = uploadedImage.imgPublicId;
        shouldDeletePreviousImage = Boolean(existing.imgPublicId);
      } else if (img !== undefined && img !== existing.img) {
        imageData.img = img;
        imageData.imgPublicId = null;
        shouldDeletePreviousImage = Boolean(existing.imgPublicId);
      }

      const variant = await VariantModel.editVariant(
        { tenantId: req.tenantId, productId, variantId },
        { attributes, colors, price, stock, isActive, ...imageData }
      );

      if (shouldDeletePreviousImage) {
        await deleteCloudinaryImage(existing.imgPublicId, {
          tenantId: req.tenantId,
        });
      }

      return res.json({ message: "Variante actualizada", variant });
    } catch (error) {
      if (uploadedImage?.imgPublicId) {
        await deleteCloudinaryImage(uploadedImage.imgPublicId, {
          tenantId: req.tenantId,
        }).catch(() => {});
      }
      next(error);
    } finally {
      await cleanupUploadedImage(req).catch(() => {});
    }
  }

  static async delete(req, res, next) {
    try {
      const { productId, id: variantId } = req.params;
      const existing = await VariantModel.getByIdForManagement({
        tenantId: req.tenantId,
        productId,
        variantId,
      });

      if (existing.imgPublicId) {
        await deleteCloudinaryImage(existing.imgPublicId, {
          tenantId: req.tenantId,
        });
      }

      await VariantModel.deleteVariant({
        tenantId: req.tenantId,
        productId,
        variantId,
      });

      return res.json({ message: "Variante eliminada" });
    } catch (error) {
      next(error);
    }
  }
}
