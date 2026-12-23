import { z } from "zod";

import { isHttpUrl } from "../../shared/utils/url.js";

import { dayBoundary } from "../../shared/schemas/date.schema.js";
import { comboSelectionEntry } from "../catalog/combos/combos.schema.js";
import { serviceBooking } from "../../shared/schemas/service.schema.js";

// READY = "listo para retirar/enviar". Es un paso opcional entre PROCESSING y
// COMPLETED (ver modules/orders/lib/state.js): un panel viejo que no lo ofrezca
// sigue funcionando igual.
const ORDER_STATUSES = [
  "NEW",
  "PROCESSING",
  "READY",
  "COMPLETED",
  "CANCELLED",
];
const ORDER_STATUS_LIST = ORDER_STATUSES.join(", ");
const FULFILLMENT_METHODS = ["DELIVERY", "PICKUP"];
const ORDER_PAYMENT_METHODS = ["CASH", "TRANSFER", "MIXED", "MERCADOPAGO"];

// Hosts de Google Maps que aceptamos en addressMapsUrl. No hay resolución del
// link (no seguimos redirects ni geocodificamos): solo evitamos que entre
// cualquier URL. `maps.app.goo.gl` es el que genera "Compartir ubicación" en
// Android/iOS, que es como la gente manda su casa en la práctica.
const MAPS_HOSTS = [
  "google.com",
  "www.google.com",
  "maps.google.com",
  "maps.app.goo.gl",
  "goo.gl",
];

// Exportada para modules/addresses/addresses.schema.js: la libreta de direcciones valida el
// mismo link con la misma whitelist (es la fuente de addressMapsUrl de la orden).
export function isGoogleMapsUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (!isHttpUrl(value)) return false;
  if (!MAPS_HOSTS.includes(url.hostname)) return false;

  // google.com y goo.gl sirven cualquier cosa: en esos exigimos el path /maps.
  if (url.hostname === "google.com" || url.hostname === "www.google.com") {
    return url.pathname.startsWith("/maps");
  }
  if (url.hostname === "goo.gl") {
    return url.pathname.startsWith("/maps");
  }

  return true;
}

// Compartido por orderCreate y orderReview: si es DELIVERY hace falta una
// ubicación (texto y/o link de Maps), lat/lng (si vienen) tienen que venir
// juntos, y el pago mixto tiene que traer su desglose de montos.
function checkFulfillmentConsistency(data, ctx) {
  if (
    data.fulfillmentMethod === "DELIVERY" &&
    !data.addressText &&
    !data.addressMapsUrl
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["addressText"],
      message:
        "Cuando fulfillmentMethod es DELIVERY hace falta addressText y/o addressMapsUrl",
    });
  }
  if ((data.addressLat != null) !== (data.addressLng != null)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["addressLng"],
      message: "addressLat y addressLng deben enviarse juntos",
    });
  }

  // Montos del pago mixto. Que SUMEN el total no se puede validar acá: el total
  // lo calcula el server desde el carrito (ver OrderModel.create, que tira
  // PAYMENT_AMOUNTS_MISMATCH). Acá solo exigimos que estén y sean coherentes
  // con el método elegido.
  if (data.paymentMethod === "MIXED") {
    for (const key of ["cashAmount", "transferAmount"]) {
      if (data[key] == null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} es obligatorio cuando paymentMethod es MIXED`,
        });
      } else if (data[key] <= 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} debe ser mayor a 0 cuando paymentMethod es MIXED`,
        });
      }
    }
  } else if (data.paymentMethod != null) {
    for (const key of ["cashAmount", "transferAmount"]) {
      if (data[key] != null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [key],
          message: `${key} solo aplica cuando paymentMethod es MIXED`,
        });
      }
    }
  }
}

/**
 * "Abona con $X": solo tiene sentido si en esta orden entra efectivo. Con
 * `TRANSFER` no hay nada que devolver, y aceptarlo dejaría al panel mostrando un
 * vuelto sobre plata que nunca va a pasar por el cajón.
 *
 * Que el monto ALCANCE para cubrir el efectivo esperado no se valida acá: el total
 * lo calcula el server desde el carrito, así que ese chequeo vive en
 * `OrderModel.create` (tira `CASH_CHANGE_TOO_LOW`), al lado del de los montos del
 * pago mixto y por el mismo motivo.
 */
function checkCashChangeFor(data, ctx) {
  if (data.cashChangeFor == null) return;

  if (data.paymentMethod === "TRANSFER" || data.paymentMethod === "MERCADOPAGO") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["cashChangeFor"],
      message: "cashChangeFor solo aplica cuando se paga en efectivo",
    });
  }
}

const cashChangeFor = z.coerce
  .number({ invalid_type_error: "cashChangeFor debe ser un número" })
  .positive("cashChangeFor debe ser mayor a 0")
  .nullable()
  .optional();

const fulfillmentFields = {
  addressText: z
    .string()
    .trim()
    .min(1, "addressText no puede estar vacío")
    .max(300, "addressText no puede superar 300 caracteres")
    .optional(),
  // Sin `nullable`, `z.coerce` convierte null en 0 y la orden queda en el Golfo de Guinea.
  addressLat: z.coerce.number().min(-90).max(90).nullable().optional(),
  addressLng: z.coerce.number().min(-180).max(180).nullable().optional(),
  addressDetails: z
    .string()
    .trim()
    .max(300, "addressDetails no puede superar 300 caracteres")
    .nullable()
    .optional(),
  addressMapsUrl: z
    .string()
    .trim()
    .max(500, "addressMapsUrl no puede superar 500 caracteres")
    .refine(isGoogleMapsUrl, "addressMapsUrl debe ser un link de Google Maps")
    .nullable()
    .optional(),
  // nullable además de optional: un front que mande `cashAmount: null` al
  // cambiar de MIXED a CASH no debería comerse un 400 (null cuenta como
  // ausente en checkFulfillmentConsistency).
  cashAmount: z.coerce
    .number({ invalid_type_error: "cashAmount debe ser un número" })
    .nonnegative("cashAmount no puede ser negativo")
    .nullable()
    .optional(),
  transferAmount: z.coerce
    .number({ invalid_type_error: "transferAmount debe ser un número" })
    .nonnegative("transferAmount no puede ser negativo")
    .nullable()
    .optional(),
  paymentNote: z
    .string()
    .trim()
    .max(300, "paymentNote no puede superar 300 caracteres")
    .nullable()
    .optional(),

  // Contacto de quien recibe el pedido. Va en `fulfillmentFields` —y no solo en
  // orderCreate— para que la revisión del admin también pueda completarlo: las
  // órdenes viejas nacieron sin teléfono y alguien tiene que poder cargarlo a
  // mano sin salir del panel.
  //
  // Texto libre acá; a E.164 lo lleva `normalizeCustomerPhone` en el service,
  // que necesita la característica del tenant y por eso no puede vivir en Zod.
  contactPhone: z
    .string()
    .trim()
    .max(30, "contactPhone no puede superar 30 caracteres")
    .nullable()
    .optional(),
  contactName: z
    .string()
    .trim()
    .max(100, "contactName no puede superar 100 caracteres")
    .nullable()
    .optional(),
};

// Una línea del pedido cuando lo arma el local (ver `items` acá abajo). Es la misma
// forma que `priceItems` ya recibe del carrito: `comboSelection` describe UNA unidad
// del combo y se multiplica por `quantity`.
//
// El PRECIO no entra nunca: lo resuelve el server (variante, promo, o precio fijo del
// combo). Es lo que hace que una venta cargada a mano no pueda cobrarse a un precio
// que no está en el catálogo.
const orderCreateItem = z.object({
  productId: z.coerce
    .number({ invalid_type_error: "productId debe ser un número" })
    .int("productId debe ser entero")
    .positive("productId inválido"),
  // Ausente en una línea de COMBO (no tiene variantes propias) y opcional en un
  // PRODUCTO de una sola variante, donde el server resuelve la default.
  variantId: z.coerce
    .number({ invalid_type_error: "variantId debe ser un número" })
    .int("variantId debe ser entero")
    .positive("variantId inválido")
    .optional(),
  // Sin `.int()`: si la cantidad puede tener decimales depende de la UNIDAD DE VENTA del
  // producto (ver Product.saleUnit), y el schema no conoce el producto. Esa regla la
  // aplica el service — mismo reparto que `variantId`, acá arriba.
  quantity: z.coerce
    .number({ invalid_type_error: "quantity debe ser un número" })
    .positive("quantity debe ser mayor a 0"),
  note: z
    .string()
    .trim()
    .max(300, "La nota de la línea no puede superar 300 caracteres")
    .nullable()
    .optional(),
  comboSelection: z
    .array(comboSelectionEntry)
    .min(1, "La selección del combo no puede estar vacía")
    .optional(),
  // Turno de una línea de SERVICIO (día, hora, para quién). Obligatorio si el
  // producto es un servicio; lo valida `resolveServiceBooking` en `priceItems`.
  service: serviceBooking.optional(),
});

// Creación de orden: entrega/retiro + método de pago.
//
// Las líneas salen del CARRITO del server salvo que vengan en `items`, que es como las
// carga el mostrador del admin: una venta del local no pasa por ningún carrito. El
// total lo resuelve el server en los dos casos.
//
// `items` solo lo honra la ruta de admin. En `/store/orders` se ignora (ver
// OrderController.create): un cliente que pudiera mandar sus propias líneas se estaría
// salteando el carrito que el resto del checkout da por cierto.
export const orderCreate = z
  .object({
    fulfillmentMethod: z.enum(FULFILLMENT_METHODS, {
      errorMap: () => ({
        message: "fulfillmentMethod debe ser DELIVERY o PICKUP",
      }),
    }),
    paymentMethod: z.enum(ORDER_PAYMENT_METHODS, {
      errorMap: () => ({
        message: "paymentMethod debe ser CASH, TRANSFER, MIXED o MERCADOPAGO",
      }),
    }),
    items: z
      .array(orderCreateItem)
      .min(1, "items no puede estar vacío")
      .optional(),
    cashChangeFor,
    ...fulfillmentFields,
  })
  .superRefine(checkFulfillmentConsistency)
  .superRefine(checkCashChangeFor);

// Para cuándo va a estar listo. Sin hora es una promesa de día, no un dato faltante.
const estimatedReady = z
  .object({
    date: z.iso.date("La fecha debe ser YYYY-MM-DD"),
    time: z
      .string({ invalid_type_error: "La hora debe ser HH:MM (24 h)" })
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "La hora debe ser HH:MM (24 h)")
      .nullable()
      .default(null),
  })
  .nullable();

export const orderEstimatedReady = z.object({ estimatedReady });

// Vía por la que entra la plata en una fila del libro de cobros. `GATEWAY`
// (MercadoPago) no se acepta para cobrar por HTTP: esas filas las escribe el webhook,
// nadie las carga a mano. Una devolución sí (ver `orderPaymentCreate`).
const MANUAL_CHANNELS = ["CASH", "TRANSFER"];

const paymentChannel = z.enum(MANUAL_CHANNELS, {
  errorMap: () => ({ message: "channel debe ser CASH o TRANSFER" }),
});

export const orderStatus = z.object({
  status: z.enum(ORDER_STATUSES, {
    errorMap: () => ({
      message: `El status debe ser uno de: ${ORDER_STATUS_LIST}`,
    }),
  }),
  note: z.string().max(500, "La nota no puede superar 500 caracteres").optional(),
  estimatedReady: estimatedReady.optional(),
  // Cómo pagó lo que faltaba, si no fue por la vía pactada.
  channel: paymentChannel.optional(),
}).refine((data) => data.estimatedReady === undefined || data.status === "PROCESSING", {
  message: "La fecha solo se manda al empezar a preparar el pedido",
  path: ["estimatedReady"],
}).refine((data) => data.channel === undefined || data.status === "COMPLETED", {
  message: "channel solo se manda al completar el pedido",
  path: ["channel"],
});

// Revisión admin: corrección inline opcional de cantidades, y — sobre todo
// para órdenes BOT, que nacen sin esto — completar/corregir entrega y pago.
// Nunca acepta precio/total (el server los re-resuelve).
export const orderReview = z
  .object({
    items: z
      .array(
        z.object({
          // Identifica la FILA a editar (OrderItem.id), no la variante: una
          // orden puede tener 2 líneas de la misma variante con notas
          // distintas, así que variantId ya no es una clave única por fila.
          id: z.coerce
            .number({ invalid_type_error: "id debe ser un número" })
            .int("id debe ser entero")
            .positive("id inválido"),
          // Ver el comentario de `quantity` en `orderCreateItem`: la regla de entero
          // depende del producto y la aplica el service.
          quantity: z.coerce
            .number({ invalid_type_error: "quantity debe ser un número" })
            .positive("quantity debe ser mayor a 0"),
          // Observación libre de la línea (ej. "sin nueces"), distinta de la nota
          // de la orden (`orderStatus.note`, hasta 500 caracteres).
          note: z
            .string()
            .max(150, "La nota de la línea no puede superar 150 caracteres")
            .nullable()
            .optional(),
          // Reprogramar el turno de una línea de SERVICIO. Reemplaza el turno
          // completo; si no viene, se conserva el que tenía.
          service: serviceBooking.optional(),
        })
      )
      .optional(),
    fulfillmentMethod: z
      .enum(FULFILLMENT_METHODS, {
        errorMap: () => ({
          message: "fulfillmentMethod debe ser DELIVERY o PICKUP",
        }),
      })
      .optional(),
    paymentMethod: z
      .enum(ORDER_PAYMENT_METHODS, {
        errorMap: () => ({
          message: "paymentMethod debe ser CASH, TRANSFER, MIXED o MERCADOPAGO",
        }),
      })
      .optional(),
    // Override manual del envío — SOLO acá, no en `fulfillmentFields`
    // (compartido con `orderCreate`): el cliente nunca fija precios, pero el
    // admin sí lo puede cargar a mano cuando el tenant no cotiza solo
    // (mostrador, bot). `null` limpia el envío explícitamente; el CHECK de la
    // DB exige que solo pueda quedar cargado si el método final es DELIVERY —
    // modules/orders/use-cases/review.js lo limpia si pasa a PICKUP.
    deliveryFee: z.coerce
      .number({ invalid_type_error: "deliveryFee debe ser un número" })
      .nonnegative("deliveryFee no puede ser negativo")
      .nullable()
      .optional(),
    // Sin `checkCashChangeFor`: si se paga en efectivo puede depender del método que la
    // orden ya tiene, así que lo valida el service.
    cashChangeFor,
    ...fulfillmentFields,
  })
  .superRefine(checkFulfillmentConsistency);

// Despacho: asignarle un repartidor a una orden DELIVERY (POST
// /orders/:id/dispatch). No es un cambio de estado — ver el comentario de
// `Order.courierId` en prisma/schema.prisma — así que no comparte schema con
// `orderStatus`.
export const orderDispatch = z.object({
  courierId: z.coerce
    .number({ required_error: "courierId es requerido", invalid_type_error: "courierId debe ser un número" })
    .int("courierId debe ser un número entero")
    .positive("courierId inválido"),
});

// «No estaba» (POST /orders/:id/delivery/failed). El motivo es opcional: en la
// puerta nadie escribe un párrafo, y exigirlo haría que el admin no lo marque.
// `.default({})` en los dos de acá: sin cuerpo JSON, Express deja `req.body` en
// undefined, y un POST sin nada que decir es el caso normal.
export const orderDeliveryFailed = z
  .object({
    reason: z
      .string({ invalid_type_error: "El motivo debe ser texto" })
      .trim()
      .max(300, "El motivo no puede superar 300 caracteres")
      .nullable()
      .optional(),
  })
  .default({});

// «Marcar entregado» con la respuesta a «¿Cómo pagó?». Sin `channel` vale el
// pactado; el service responde PAYMENT_CHANNEL_REQUIRED si no hay de dónde sacarlo.
export const orderDelivered = z
  .object({
    channel: paymentChannel.optional(),
  })
  .default({});

// «Actualizar ubicación»: un link de Maps, con la misma whitelist que el alta.
export const orderLocation = z.object({
  addressMapsUrl: z
    .string({ required_error: "addressMapsUrl es requerido" })
    .trim()
    .max(500, "addressMapsUrl no puede superar 500 caracteres")
    .refine(isGoogleMapsUrl, "addressMapsUrl debe ser un link de Google Maps"),
});

const paymentNote = z
  .string()
  .max(500, "La nota no puede superar 500 caracteres")
  .optional();

// `channel` es opcional porque casi siempre se deriva del método de pago de la
// orden; hace falta cuando la orden es MIXED o todavía no tiene método definido
// (el service responde PAYMENT_CHANNEL_REQUIRED si no puede derivarlo).
export const orderConfirmDeposit = z.object({
  note: paymentNote,
  channel: paymentChannel.optional(),
});

// Confirmación manual de que la transferencia llegó (la revisa un asistente,
// no hay verificación automática). `amount` permite declarar cuánto entró
// realmente; sin él se asume lo que la orden todavía debe por transferencia.
export const orderConfirmTransfer = z.object({
  note: paymentNote,
  amount: z.coerce
    .number({ invalid_type_error: "amount debe ser un número" })
    .positive("amount debe ser mayor a 0")
    .optional(),
  // Comprobantes que quien confirma está mirando (ver orderReceiptCreate). Se
  // enlazan a la fila del libro que genera esta confirmación. Sirven tanto para
  // los ya cargados antes como para el que viaja en este mismo request multipart.
  receiptIds: z
    .array(z.coerce.number().int().positive("receiptIds debe traer ids válidos"))
    .optional(),
});

// Comprobante de transferencia adjunto a la orden: el archivo va como multipart
// (campo `receipt`), acá solo viaja la nota opcional. Subirlo NO confirma nada —
// es evidencia; la confirmación la hace una persona mirando la cuenta.
export const orderReceiptCreate = z.object({
  note: paymentNote,
});

// Params de las rutas anidadas de comprobantes. NO se puede reusar `validateId`:
// `validate` pisa `req.params` con lo que devuelve Zod, y como Zod descarta las
// claves que no declara, el `receiptId` se perdería antes de llegar al controller.
export const orderReceiptParams = z.object({
  id: z.coerce.number().int().positive("ID inválido"),
  receiptId: z.coerce.number().int().positive("ID de comprobante inválido"),
});

// Cobro total dado por bueno a mano (mueve paymentStatus a PAID_IN_FULL). Es la
// contraparte manual del webhook de MercadoPago para efectivo/transferencia.
export const orderConfirmPayment = z.object({
  note: paymentNote,
  channel: paymentChannel.optional(),
});

// Alta directa en el libro de cobros: `POST /orders/:id/payments`. Acá `channel`
// SÍ es obligatorio — es un registro manual, no hay nada de dónde derivarlo.
//
// `GATEWAY` vale solo para `REFUND`: la devolución se hace en Mercado Pago y se anota
// acá. Anotarla como efectivo la sacaría de un cajón del que nunca salió.
export const orderPaymentCreate = z
  .object({
    kind: z.enum(["DEPOSIT", "PAYMENT", "REFUND"], {
      errorMap: () => ({ message: "kind debe ser DEPOSIT, PAYMENT o REFUND" }),
    }),
    channel: z.enum([...MANUAL_CHANNELS, "GATEWAY"], {
      errorMap: () => ({ message: "channel debe ser CASH, TRANSFER o, en una devolución, GATEWAY" }),
    }),
    amount: z.coerce
      .number({ invalid_type_error: "amount debe ser un número" })
      .positive("amount debe ser mayor a 0"),
    note: paymentNote,
  })
  .refine(({ kind, channel }) => channel !== "GATEWAY" || kind === "REFUND", {
    message: "Un cobro de Mercado Pago no se carga a mano: lo anota el aviso de pago",
    path: ["channel"],
  });

const orderStatusFilter = z
  .enum(ORDER_STATUSES, {
    errorMap: () => ({
      message: `El status debe ser uno de: ${ORDER_STATUS_LIST}`,
    }),
  })
  .optional();

export const orderQuery = z.object({
  status: orderStatusFilter,
  fulfillmentMethod: z
    .enum(FULFILLMENT_METHODS, {
      errorMap: () => ({
        message: "fulfillmentMethod debe ser DELIVERY o PICKUP",
      }),
    })
    .optional(),
  search: z.string().optional(),
  limit: z.coerce
    .number()
    .int()
    .positive()
    .max(100, "El límite máximo es 100")
    .default(10),
  offset: z.coerce.number().int().min(0).default(0),
});

/**
 * El filtro de la planilla de órdenes. Es un schema propio y no `orderQuery`
 * porque acepta un rango de fechas: agregárselo al del listado se lo daría
 * también a `/orders/all` y `/orders/counts`, que no lo soportan y lo
 * ignorarían en silencio.
 *
 * Sin paginación a propósito: la planilla es el período entero o no sirve.
 */
export const orderExportQuery = z.object({
  status: orderStatusFilter,
  search: z.string().optional(),
  from: dayBoundary("start", "desde"),
  to: dayBoundary("end", "hasta"),
});

/**
 * El token de seguimiento en la URL (`GET /store/orders/track/:token`).
 *
 * `randomBytes(16).toString("base64url")` da siempre 22 caracteres del alfabeto
 * base64url (ver shared/utils/tokens.js). Se valida la FORMA antes de tocar la base: lo
 * que no tiene forma de token no puede ser ninguno, y así una URL cortada al
 * copiarla se responde sin una query de por medio.
 */
export const orderTrackParams = z.object({
  token: z
    .string()
    .regex(/^[A-Za-z0-9_-]{22}$/, "Link de seguimiento inválido"),
});
