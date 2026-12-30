import { Router } from "express";
import { OrderController } from "./orders.controller.js";
import { validate } from "../../shared/middleware/validate.js";
import { validateId } from "../../shared/schemas/id.schema.js";
import {
  orderQuery,
  orderCreate,
  orderTrackParams,
  orderContactUpdate,
} from "./orders.schema.js";
import { optionalStoreAuth, verifyStoreToken } from "../auth/auth.middleware.js";
import { resolveCartOwner } from "../cart/guest-cart.middleware.js";
import {
  orderTrackLimiter,
  guestCheckoutLimiter,
} from "../../shared/middleware/rateLimit.js";
import { createError } from "../../shared/utils/error.js";

export const storeOrdersRouter = Router();

// OrderController.create es compartido con la ruta admin (modules/orders/orders.routes.js), que
// crea órdenes ya validadas por un humano. Las que entran por acá las carga el
// cliente: quedan como STORE y no pasan a producción hasta que una persona de la
// casa las acepta (ver `needsAcceptance` en modules/orders/lib/state.js).
function markStoreOrigin(req, _res, next) {
  req.orderOrigin = "STORE";
  next();
}

// El schema `orderCreate` es compartido con la ruta de admin y por eso ACEPTA
// `items`, pero acá no significan nada: el pedido de un cliente sale del carrito,
// que es lo único que pasó por las validaciones de `cart.add`.
//
// Se rechaza en vez de ignorarse. El controller igual los descarta por origin,
// pero un 201 que tiró a la basura media petición es indistinguible de uno que
// hizo lo que le pidieron: quien mande items se va a enterar cuando la orden no
// tenga lo que mandó, lejos de la línea que lo causó.
function rejectExplicitItems(req, _res, next) {
  if (req.body?.items !== undefined) {
    return next(
      createError(
        "Esta ruta no acepta items: el pedido sale del carrito",
        "ITEMS_NOT_ALLOWED",
        400
      )
    );
  }
  next();
}

// Confirmar el pedido NO exige cuenta, igual que el carrito (modules/cart/store-cart.routes.js):
// `optionalStoreAuth` deja pasar con o sin token y `resolveCartOwner` resuelve el
// dueño como { userId } o { guestId } de la cookie httpOnly. El invitado, a cambio,
// tiene que dar nombre y teléfono sí o sí — sin cuenta no hay otra forma de
// contactarlo (ver OrderModel.create).
//
// `rejectExplicitItems` va primero de todo: si el pedido se va a rechazar, que no
// emita antes la cookie de invitado ni resuelva un carrito. Y va antes de
// `validate` porque "acá no van items" es mejor diagnóstico que "tu items está
// mal formado".
//
// `guestCheckoutLimiter` queda en el medio por las dos mitades del mismo criterio:
// después de `optionalStoreAuth` porque necesita saber si hay sesión para saltear a
// los logueados, y antes de `resolveCartOwner` para que un 429 no deje emitida una
// cookie de invitado que nadie va a usar.
storeOrdersRouter.post(
  "/",
  rejectExplicitItems,
  optionalStoreAuth,
  guestCheckoutLimiter,
  resolveCartOwner,
  markStoreOrigin,
  validate({ body: orderCreate }),
  OrderController.create
);

// Seguimiento sin cuenta. La ÚNICA lectura de orden que no pide token de cliente:
// la credencial es el token del link, 128 bits de los que la base guarda solo el hash.
//
// Va ANTES de `GET /:id` por prolijidad de lectura, no por necesidad: son dos
// segmentos contra uno y no se pisan.
//
// El teléfono NO alcanza para entrar acá, y esa es la decisión de fondo: un
// teléfono es un identificador público, así que "tipeá tu número y mirá tus
// pedidos" deja que cualquiera lea los de cualquiera con una sola request. El
// costo aceptado es el del portador: quien reciba el link reenviado ve ESE pedido
// (y solo ese — un token no lista los demás del mismo número).
//
// `validate` primero: lo que no tiene forma de token se rechaza sin ir a la base.
storeOrdersRouter.get(
  "/track/:token",
  orderTrackLimiter,
  validate({ params: orderTrackParams }),
  OrderController.trackByToken
);

// Corregir el teléfono mal escrito, mientras nadie del negocio haya tomado el pedido.
// Hasta ahí el link lo tiene solo quien compró: el negocio lo manda al responder.
storeOrdersRouter.patch(
  "/track/:token/contact",
  orderTrackLimiter,
  validate({ params: orderTrackParams, body: orderContactUpdate }),
  OrderController.updateContact
);

// El historial sí sigue siendo de la cuenta: un invitado no tiene con qué probar
// que una orden es suya. Lo que ve al confirmar sale de la respuesta del POST,
// junto con el token de seguimiento de arriba.
storeOrdersRouter.get(
  "/",
  verifyStoreToken,
  validate({ query: orderQuery }),
  OrderController.getAll
);
// La vista de staff es del panel: acá decide el rol del token, y un token viejo de
// staff (emitido antes de que el login de tienda filtrara por rol) vería cualquier orden.
function forceCustomerView(req, _res, next) {
  req.customerViewOnly = true;
  next();
}

storeOrdersRouter.get(
  "/:id",
  verifyStoreToken,
  forceCustomerView,
  validate({ params: validateId }),
  OrderController.getById
);

storeOrdersRouter.patch(
  "/:id/contact",
  verifyStoreToken,
  validate({ params: validateId, body: orderContactUpdate }),
  OrderController.updateContact
);
