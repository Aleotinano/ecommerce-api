import { Router } from "express";
import { MercadoPagoController } from "./mercadopago.controller.js";
import { validate } from "../../shared/middleware/validate.js";
import { orderTrackParams } from "../orders/orders.schema.js";
import { orderTrackLimiter } from "../../shared/middleware/rateLimit.js";

export const storeMercadopagoRouter = Router();

// Pagar no pide cuenta: la tienda compra como invitado, y el token del link de
// seguimiento es la misma credencial que ya alcanza para ver el pedido.
storeMercadopagoRouter.post(
  "/track/:token",
  orderTrackLimiter,
  validate({ params: orderTrackParams }),
  MercadoPagoController.createCheckout
);
