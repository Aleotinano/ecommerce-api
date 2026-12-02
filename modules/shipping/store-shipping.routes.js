import { Router } from "express";
import { StoreShippingController } from "./store-shipping.controller.js";
import { validate } from "../../shared/middleware/validate.js";
import { storeDeliveryQuote } from "./shipping.schema.js";
import { optionalStoreAuth } from "../auth/auth.middleware.js";
import { resolveCartOwner } from "../cart/guest-cart.middleware.js";

export const storeShippingRouter = Router();

// Sin auth obligatoria: un invitado tiene que poder cotizar el envío igual que
// uno logueado (mismo criterio que /store/cart y el checkout de invitado en
// /store/orders). `resolveCartOwner` resuelve el dueño como { userId } o
// { guestId } de la cookie httpOnly — es lo que usa el controller para leer
// el subtotal real del carrito.
storeShippingRouter.post(
  "/quote",
  optionalStoreAuth,
  resolveCartOwner,
  validate({ body: storeDeliveryQuote }),
  StoreShippingController.quote
);
