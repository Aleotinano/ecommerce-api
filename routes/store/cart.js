import { Router } from "express";
import { cartController } from "../../controllers/cart.js";
import { optionalStoreAuth } from "../../modules/auth/auth.middleware.js";
import { resolveCartOwner } from "../../middleware/guestCart.js";
import { validate } from "../../shared/middleware/validate.js";
import { productIdParam } from "../../modules/catalog/products/products.schema.js";
import { cartItemBody, cartQuantityBody } from "../../schemas/cart.schema.js";
import { comboSelectionBody } from "../../modules/catalog/combos/combos.schema.js";

export const storeCartRouter = Router();

const validateItem = validate({ params: productIdParam, body: cartItemBody });
const validateQuantity = validate({ params: productIdParam, body: cartQuantityBody });
const validateComboBody = validate({ params: productIdParam, body: comboSelectionBody });

// Carrito accesible sin login: optionalStoreAuth deja pasar con o sin token
// (req.user null si no hay/ es inválido), resolveCartOwner resuelve el dueño del
// carrito como { userId } si está logueado o { guestId } (cookie httpOnly) si no.
storeCartRouter.use(optionalStoreAuth, resolveCartOwner);

storeCartRouter.get("/", cartController.getCart);
storeCartRouter.post("/combo/:productId", validateComboBody, cartController.addCombo);
storeCartRouter.post("/:productId", validateItem, cartController.add);
storeCartRouter.patch("/:productId", validateItem, cartController.remove);
// FIJA la cantidad (ver routes/cart.js): el verbo de un input numérico de kilos.
storeCartRouter.put("/:productId", validateQuantity, cartController.setQuantity);
storeCartRouter.delete("/", cartController.clear);
