import { CategoryModel } from "./categories.service.js";
import {
  deleteCloudinaryImage,
  uploadImageToCloudinary,
} from "../../../shared/storage/images.js";
import {
  cleanupUploadedImage,
  getUploadedImageFile,
} from "../../../shared/middleware/upload.js";

const CATEGORY_IMAGE_ENTITY = "categories";

export class CategoryController {
  static async getAll(req, res, next) {
    try {
      const includeChildren = req.query.includeChildren === "true";
      const categories = await CategoryModel.getAll({
        tenantId: req.tenantId,
        type: req.search?.type,
        includeChildren,
      });
      res.json(categories);
    } catch (error) {
      next(error);
    }
  }

  static async getTree(req, res, next) {
    try {
      const categories = await CategoryModel.getTreeWithSummary({
        tenantId: req.tenantId,
        type: req.search?.type,
      });
      res.json(categories);
    } catch (error) {
      next(error);
    }
  }

  static async getById(req, res, next) {
    try {
      const { id } = req.params;
      const category = await CategoryModel.getById({
        tenantId: req.tenantId,
        id,
      });

      res.json({ message: "categoria", category: category });
    } catch (error) {
      next(error);
    }
  }

  static async create(req, res, next) {
    const uploadedFile = getUploadedImageFile(req);
    let uploadedImage;

    try {
      const { name, description, isActive, icon, imageUrl, parentId, type } = req.body;

      if (uploadedFile) {
        uploadedImage = await uploadImageToCloudinary(uploadedFile.path, {
          tenantId: req.tenantId,
          entity: CATEGORY_IMAGE_ENTITY,
        });
      }

      const category = await CategoryModel.create({
        tenantId: req.tenantId,
        name,
        description,
        isActive,
        icon,
        imageUrl: uploadedImage?.img ?? imageUrl,
        imgPublicId: uploadedImage?.imgPublicId ?? null,
        parentId,
        type,
      });

      res.status(201).json({
        message: "Categoria creada",
        category: category,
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

  static async setAttributes(req, res, next) {
    try {
      const { attributeKeys, newAttributes, labels, attributeOrder, attributeValues, confirmHide } =
        req.body;
      const attributes = await CategoryModel.setAttributes({
        tenantId: req.tenantId,
        id: req.params.id,
        attributeKeys,
        newAttributes,
        labels,
        attributeOrder,
        attributeValues,
        confirmHide,
      });
      res.json({ message: "Atributos de la categoría guardados", ...attributes });
    } catch (error) {
      next(error);
    }
  }

  static async edit(req, res, next) {
    const uploadedFile = getUploadedImageFile(req);
    let uploadedImage;

    try {
      const { id } = req.params;
      const existing = await CategoryModel.getByIdForManagement({
        tenantId: req.tenantId,
        id,
      });
      const { name, description, isActive, icon, imageUrl, parentId, type } = req.body;

      const imageData = {};
      let shouldDeletePreviousImage = false;

      if (uploadedFile) {
        uploadedImage = await uploadImageToCloudinary(uploadedFile.path, {
          tenantId: req.tenantId,
          entity: CATEGORY_IMAGE_ENTITY,
        });
        imageData.imageUrl = uploadedImage.img;
        imageData.imgPublicId = uploadedImage.imgPublicId;
        shouldDeletePreviousImage = Boolean(existing.imgPublicId);
      } else if (imageUrl !== undefined && imageUrl !== existing.imageUrl) {
        imageData.imageUrl = imageUrl;
        imageData.imgPublicId = null;
        shouldDeletePreviousImage = Boolean(existing.imgPublicId);
      }

      const category = await CategoryModel.edit({
        tenantId: req.tenantId,
        id,
        name,
        description,
        isActive,
        icon,
        parentId,
        type,
        ...imageData,
      });

      if (shouldDeletePreviousImage) {
        await deleteCloudinaryImage(existing.imgPublicId, {
          tenantId: req.tenantId,
        });
      }

      res.json({ message: "Categoria editada", category: category });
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
      const { id } = req.params;

      const category = await CategoryModel.delete({
        tenantId: req.tenantId,
        id,
      });

      if (category.imgPublicId) {
        await deleteCloudinaryImage(category.imgPublicId, {
          tenantId: req.tenantId,
        }).catch(() => {});
      }

      res.json({ message: "Categoria eliminada", category });
    } catch (error) {
      next(error);
    }
  }
}
