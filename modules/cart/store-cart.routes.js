import { Router } from "express";
import { CartController } from "./cart.controller.js";
import { optionalStoreAuth } from "../auth/auth.middleware.js";
import { resolveCartOwner } from "./guest-cart.middleware.js";
import { validate } from "../../shared/middleware/validate.js";
import { productIdParam } from "../catalog/products/products.schema.js";
import { cartItemBody, cartQuantityBody } from "./cart.schema.js";
import { comboSelectionBody } from "../catalog/combos/combos.schema.js";

export const storeCartRouter = Router();

const validateItem = validate({ params: productIdParam, body: cartItemBody });
const validateQuantity = validate({ params: productIdParam, body: cartQuantityBody });
const validateComboBody = validate({ params: productIdParam, body: comboSelectionBody });

// Carrito accesible sin login: optionalStoreAuth deja pasar con o sin token
// (req.user null si no hay/ es inválido), resolveCartOwner resuelve el dueño del
// carrito como { userId } si está logueado o { guestId } (cookie httpOnly) si no.
storeCartRouter.use(optionalStoreAuth, resolveCartOwner);

storeCartRouter.get("/", CartController.getCart);
storeCartRouter.post("/combo/:productId", validateComboBody, CartController.addCombo);
storeCartRouter.post("/:productId", validateItem, CartController.add);
storeCartRouter.patch("/:productId", validateItem, CartController.remove);
// FIJA la cantidad: el verbo de un input numérico de kilos.
storeCartRouter.put("/:productId", validateQuantity, CartController.setQuantity);
storeCartRouter.delete("/", CartController.clear);
