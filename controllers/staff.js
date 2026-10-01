import { StaffModel } from "../services/staff.js";

export class StaffController {
  static async list(req, res, next) {
    try {
      const staff = await StaffModel.list({ tenantId: req.tenantId });
      return res.json({ staff });
    } catch (error) {
      next(error);
    }
  }

  static async create(req, res, next) {
    try {
      const member = await StaffModel.create({ tenantId: req.tenantId, ...req.body });
      return res.status(201).json({ message: `Cuenta de ${member.username} creada`, member });
    } catch (error) {
      next(error);
    }
  }

  static async update(req, res, next) {
    try {
      const member = await StaffModel.update({
        tenantId: req.tenantId,
        id: req.params.id,
        role: req.body.role,
        isActive: req.body.isActive,
        actorId: req.user.id,
      });
      return res.json({ message: "Cuenta actualizada", member });
    } catch (error) {
      next(error);
    }
  }

  static async resetPassword(req, res, next) {
    try {
      await StaffModel.resetPassword({
        tenantId: req.tenantId,
        id: req.params.id,
        password: req.body.password,
      });
      return res.json({ message: "Contraseña actualizada" });
    } catch (error) {
      next(error);
    }
  }
}
