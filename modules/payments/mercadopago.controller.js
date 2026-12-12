import { MercadoPagoModel } from "./mercadopago.service.js";
import { MercadoPagoOAuthModel } from "./oauth.service.js";
import { DEFAULTS } from "../../config.js";

export class MercadoPagoController {
  static async account(req, res, next) {
    try {
      return res.json(await MercadoPagoModel.getAccount({ tenantId: req.tenantId }));
    } catch (error) {
      next(error);
    }
  }

  static async createCheckout(req, res, next) {
    try {
      const { initPoint, amount } = await MercadoPagoModel.createCheckout({
        tenantId: req.tenantId,
        tenantSlug: req.tenantSlug,
        token: req.params.token,
      });

      return res.status(201).json({ init_point: initPoint, amount });
    } catch (error) {
      next(error);
    }
  }

  static async webhook(req, res, next) {
    try {
      // MP manda el id en el cuerpo y, según la versión del aviso, también en la query.
      const paymentId = req.body?.data?.id ?? req.query?.["data.id"];
      const type = req.body?.type ?? req.query?.type;

      if (!paymentId || type !== "payment") return res.sendStatus(200);

      const result = await MercadoPagoModel.handleWebhook({
        tenantId: Number(req.params.tenantId),
        paymentId: String(paymentId),
      });
      return res.json({ result });
    } catch (error) {
      next(error);
    }
  }
}

export class MercadoPagoOAuthController {
  static async connect(req, res, next) {
    try {
      const url = MercadoPagoOAuthModel.connectUrl({ tenantId: req.tenantId, userId: req.user.id });
      return res.json({ url });
    } catch (error) {
      next(error);
    }
  }

  // Es la vuelta desde MP en el navegador del comercio: siempre termina en una
  // redirección al panel, nunca en un JSON que la persona vería pelado.
  static async callback(req, res) {
    const back = (params) => {
      const url = new URL("/dashboard/config", DEFAULTS.APP_URL);
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
      return res.redirect(302, url.toString());
    };

    const { code, state, error } = req.query;
    if (error || !code || !state) {
      return back({ mercadopago: "error", code: error === "access_denied" ? "ACCESS_DENIED" : "MISSING_CODE" });
    }

    try {
      await MercadoPagoOAuthModel.completeConnection({ code: String(code), state: String(state) });
      return back({ mercadopago: "connected" });
    } catch (err) {
      return back({ mercadopago: "error", code: err.code ?? "UNKNOWN" });
    }
  }
}
