import { z } from "zod";
import { serviceBooking } from "../../shared/schemas/service.schema.js";

// Body de POST/PATCH /cart/:productId — `variantId` es obligatorio solo si el
// producto es VARIANTE (lo valida el service, no acá: el schema no conoce el tipo
// del producto). Ausente/undefined para UNIDAD/COMBO.
export const cartItemBody = z.object({
  variantId: z.coerce
    .number({ invalid_type_error: "El ID de variante debe ser un número" })
    .int("El ID de variante debe ser un número entero")
    .positive("ID de variante inválido")
    .optional(),
  // Turno: obligatorio si el producto es un SERVICIO, prohibido si no (lo decide
  // `resolveServiceBooking`, que conoce el producto). Solo lo lee `POST`; en `PATCH`
  // (restar 1) no tiene sentido y se ignora.
  service: serviceBooking.optional(),
});

// Body de PUT /cart/:productId — fija la cantidad de la línea en vez de sumar de a uno.
// Sin `.int()`: si admite decimales depende de la unidad de venta del producto, y eso
// lo valida el service (mismo reparto que `variantId`). `0` es válido y borra la línea:
// es lo que manda un input que se vacía.
export const cartQuantityBody = cartItemBody.extend({
  quantity: z.coerce
    .number({
      required_error: "La cantidad es requerida",
      invalid_type_error: "La cantidad debe ser un número",
    })
    .min(0, "La cantidad no puede ser negativa"),
});
