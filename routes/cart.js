import { Router } from "express";
import { cartController } from "../controllers/cart.js";
import { verifyToken } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { productIdParam } from "../schemas/product.schema.js";
import { cartItemBody, cartQuantityBody } from "../schemas/cart.schema.js";
import { comboSelectionBody } from "../schemas/combo.schema.js";

export const cartRouter = Router();

const validation = {
  item: validate({ params: productIdParam, body: cartItemBody }),
  quantity: validate({ params: productIdParam, body: cartQuantityBody }),
  comboBody: validate({ params: productIdParam, body: comboSelectionBody }),
};

cartRouter.get("/", verifyToken, cartController.getCart);

cartRouter.post(
  "/combo/:productId",
  verifyToken,
  validation.comboBody,
  cartController.addCombo
);

cartRouter.post(
  "/:productId",
  verifyToken,
  validation.item,
  cartController.add
);

cartRouter.patch(
  "/:productId",
  verifyToken,
  validation.item,
  cartController.remove
);

// FIJA la cantidad, a diferencia del POST/PATCH de arriba que suman y restan de a uno.
// Es el verbo que necesita un producto que se vende por peso: la cantidad sale de un
// input, no de apretar "+" siete veces, y mandar el valor absoluto evita la carrera de
// dos pestañas calculando el delta contra lo mismo.
cartRouter.put(
  "/:productId",
  verifyToken,
  validation.quantity,
  cartController.setQuantity
);

cartRouter.delete("/", verifyToken, cartController.clear);
