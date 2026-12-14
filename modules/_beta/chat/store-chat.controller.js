import { ChatModel } from "./index.js";

export class ChatController {
  static async sendMessage(req, res, next) {
    try {
      const { message, history } = req.body;

      const { reply } = await ChatModel.sendMessage({
        tenantId: req.tenantId,
        user: req.user ?? null,
        message,
        history,
      });

      return res.json({ reply });
    } catch (error) {
      next(error);
    }
  }
}
