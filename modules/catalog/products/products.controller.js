import { ProductModel } from "./products.service.js";
import { can, PERMISSIONS } from "../../auth/lib/permissions.js";
import {
  deleteCloudinaryImage,
  uploadImageToCloudinary,
} from "../../../shared/storage/images.js";
import {
  cleanupUploadedImage,
  getUploadedImageFile,
} from "../../../shared/middleware/upload.js";

const PRODUCT_IMAGE_ENTITY = "products";

export class ProductController {
  static async getAll(req, res, next) {
    try {
      const {
        name,
        categoryId,
        type,
        attributes,
        minPrice,
        maxPrice,
        isActive,
        limit,
        offset,
      } = req.search;

      const isAdmin = can(req.user?.role, PERMISSIONS.CATALOGO);

      const pagination = await ProductModel.getAll({
        tenantId: req.tenantId,
        name,
        categoryId,
        type,
        variantAttributes: attributes,
        minPrice,
        maxPrice,
        isActive: isAdmin ? isActive : undefined,
        limit,
        offset,
        includeInactive: isAdmin,
      });

      return res.json(pagination);
    } catch (error) {
      next(error);
    }
  }

  static async getVariantOptions(req, res, next) {
    try {
      const options = await ProductModel.getVariantOptions({
        tenantId: req.tenantId,
      });
      return res.json(options);
    } catch (error) {
      next(error);
    }
  }

  static async getStats(req, res, next) {
    try {
      const stats = await ProductModel.getStats({ tenantId: req.tenantId });
      return res.json(stats);
    } catch (error) {
      next(error);
    }
  }

  static async getComboOptions(req, res, next) {
    try {
      const { id } = req.params;
      const options = await ProductModel.getComboOptions({
        tenantId: req.tenantId,
        id,
        includeInactive: true,
      });
      return res.json(options);
    } catch (error) {
      next(error);
    }
  }

  static async getById(req, res, next) {
    try {
      const { id } = req.params;
      const product = await ProductModel.getById({ tenantId: req.tenantId, id });

      return res.json(product);
    } catch (error) {
      next(error);
    }
  }

  static async create(req, res, next) {
    const uploadedFile = getUploadedImageFile(req);
    let uploadedImage;

    try {
      const {
        name,
        description,
        categoryId,
        price,
        stock,
        saleUnit,
        img,
        isActive,
        type,
        variants = [],
        comboMinItems,
        comboMaxItems,
        comboOptions,
        comboCategoryOptions,
        serviceRecipient,
        serviceRecipientLabel,
        prepTimeValue,
        prepTimeUnit,
      } = req.body;

      if (uploadedFile) {
        uploadedImage = await uploadImageToCloudinary(uploadedFile.path, {
          tenantId: req.tenantId,
          entity: PRODUCT_IMAGE_ENTITY,
        });
      }

      const newProduct = await ProductModel.create({
        tenantId: req.tenantId,
        name,
        description,
        categoryId,
        price,
        stock,
        saleUnit,
        img: uploadedImage?.img ?? img,
        imgPublicId: uploadedImage?.imgPublicId ?? null,
        isActive,
        type,
        variants,
        comboMinItems,
        comboMaxItems,
        comboOptions,
        comboCategoryOptions,
        serviceRecipient,
        serviceRecipientLabel,
        prepTimeValue,
        prepTimeUnit,
      });

      return res.status(201).json({
        message: "producto creado",
        producto: newProduct,
      });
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
      const { id } = req.params;
      const existing = await ProductModel.getByIdForManagement({
        tenantId: req.tenantId,
        id,
      });
      const {
        name,
        description,
        categoryId,
        price,
        saleUnit,
        img,
        isActive,
        type,
        variants,
        comboMinItems,
        comboMaxItems,
        comboOptions,
        comboCategoryOptions,
        serviceRecipient,
        serviceRecipientLabel,
        prepTimeValue,
        prepTimeUnit,
        confirmHide,
      } = req.body;

      const imageData = {};
      let shouldDeletePreviousImage = false;

      if (uploadedFile) {
        uploadedImage = await uploadImageToCloudinary(uploadedFile.path, {
          tenantId: req.tenantId,
          entity: PRODUCT_IMAGE_ENTITY,
        });
        imageData.img = uploadedImage.img;
        imageData.imgPublicId = uploadedImage.imgPublicId;
        shouldDeletePreviousImage = Boolean(existing.imgPublicId);
      } else if (img !== undefined && img !== existing.img) {
        imageData.img = img;
        imageData.imgPublicId = null;
        shouldDeletePreviousImage = Boolean(existing.imgPublicId);
      }

      const updatedProduct = await ProductModel.edit(
        { tenantId: req.tenantId, id },
        {
          name,
          description,
          categoryId,
          price,
          saleUnit,
          isActive,
          type,
          variants,
          comboMinItems,
          comboMaxItems,
          comboOptions,
          comboCategoryOptions,
          serviceRecipient,
          serviceRecipientLabel,
          prepTimeValue,
          prepTimeUnit,
          confirmHide,
          ...imageData,
        }
      );

      if (shouldDeletePreviousImage) {
        await deleteCloudinaryImage(existing.imgPublicId, {
          tenantId: req.tenantId,
        });
      }

      return res.json({
        message: "Producto actualizado",
        product: updatedProduct,
      });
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

  static async assignCategory(req, res, next) {
    try {
      const { id } = req.params;
      const { categoryId, confirmHide } = req.body;

      const updatedProduct = await ProductModel.assignCategory({
        tenantId: req.tenantId,
        id,
        categoryId,
        confirmHide,
      });

      return res.json({
        message: "Categoría del producto actualizada",
        product: updatedProduct,
      });
    } catch (error) {
      next(error);
    }
  }

  static async delete(req, res, next) {
    try {
      const { id } = req.params;
      const existing = await ProductModel.getByIdForManagement({
        tenantId: req.tenantId,
        id,
      });

      if (existing.imgPublicId) {
        await deleteCloudinaryImage(existing.imgPublicId, {
          tenantId: req.tenantId,
        });
      }

      const deletedProduct = await ProductModel.delete({
        tenantId: req.tenantId,
        id,
      });

      return res.json({
        message: "Producto eliminado correctamente",
        product: deletedProduct,
      });
    } catch (error) {
      next(error);
    }
  }
}
