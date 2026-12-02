import { Router } from "express";
import { StoreDeliveryController } from "../../controllers/store/delivery.js";
import { validate } from "../../shared/middleware/validate.js";
import { storeDeliveryQuote } from "../../schemas/delivery.schema.js";
import { optionalStoreAuth } from "../../modules/auth/auth.middleware.js";
import { resolveCartOwner } from "../../modules/cart/guest-cart.middleware.js";

export const storeDeliveryRouter = Router();

// Sin auth obligatoria: un invitado tiene que poder cotizar el envío igual que
// uno logueado (mismo criterio que /store/cart y el checkout de invitado en
// /store/orders). `resolveCartOwner` resuelve el dueño como { userId } o
// { guestId } de la cookie httpOnly — es lo que usa el controller para leer
// el subtotal real del carrito.
storeDeliveryRouter.post(
  "/quote",
  optionalStoreAuth,
  resolveCartOwner,
  validate({ body: storeDeliveryQuote }),
  StoreDeliveryController.quote
);
