---
lado: contrato
---

# Checkout: entrega, pago y pedido por WhatsApp

> Última actualización: 2026-09-05.
> Cubre `POST /store/orders` (y su gemelo de backoffice `POST /orders`), que desde 2026-07-23 **ya
> no acepta un body vacío**. Si tu front todavía manda `POST /store/orders` sin nada, recibe un 400.
> Los dos comparten el schema `orderCreate`, pero **ya no son idénticos**: el de backoffice acepta
> líneas explícitas en `items` y el de la tienda las ignora (§2).

> [!warning] Breaking en `POST /orders` (mostrador, 2026-09-05)
> - **Es solo de ADMIN/STAFF.** Con un token `CUSTOMER` responde 403; antes lo dejaba pasar, y esa
>   orden esquivaba el review, el modo carta y las coordenadas de envío. El cliente compra por
>   `POST /store/orders`, que no pide cuenta.
> - **`items` pasó a ser obligatorio** (400 `ITEMS_REQUIRED`): la ruta ya no convierte el carrito de
>   quien la llama, que era el del propio operador.
> - **La orden ya no queda a nombre de quien la carga.** Sale con `usuario: null` y el cliente se
>   identifica por `contactName`/`contactPhone`. Mandá `contactName`: sin él la orden queda sin
>   nombre (antes se le pegaba el username del admin, y el tablero mostraba todas las ventas del
>   local como suyas). Se puede completar después con `POST /orders/:id/review`.

---

## 1. El flujo en tres pantallas

El cliente arma el carrito como siempre. Antes de confirmar hay que juntar tres cosas:

1. **Cómo paga** — efectivo, transferencia o mixto (con los montos de cada vía).
2. **Cómo lo recibe** — retiro en el local o envío a domicilio (con la ubicación).
3. **Confirmar** — el backend crea la orden y devuelve un link de WhatsApp con el pedido redactado;
   el front lo abre y el cliente manda el mensaje al negocio desde su propio WhatsApp.

El mensaje **no lo manda el servidor**. Sale del teléfono del cliente, así que el negocio recibe un
chat normal, con el cliente del otro lado, sin necesidad de plantillas aprobadas por Meta.

La orden ya quedó creada en `NEW` **antes** de que se mande el mensaje. Del otro lado, un admin
la revisa y recién ahí puede pasarla a producción. Si el cliente nunca manda el WhatsApp, la orden
igual existe.

---

## 2. `POST /store/orders`

**Headers:** `X-Tenant-Slug: <slug>` (o subdominio) + `Authorization: Bearer <token>`.
**Precondición:** el carrito no puede estar vacío (`400 EMPTY_CART`).

Los ítems, precios y total **no se mandan**: los resuelve el server desde el carrito. El body solo
describe entrega y pago.

> [!warning] El `items` del schema no es para vos (2026-08-11)
> Desde el mostrador del backoffice, `orderCreate` acepta un array `items` con las líneas explícitas
> del pedido, y como el schema es **compartido** lo vas a ver en la validación de esta ruta. Pero
> **`items` solo lo honra `POST /orders`**: acá la petición se rechaza entera con
> `400 ITEMS_NOT_ALLOWED`, sin tocar el carrito ni crear nada.
>
> Del lado del tipado ya no se puede escribir: `CreateOrderInput` declara `items?: never` y el body
> con líneas es otro tipo (`CreateAdminOrderInput`), que vive del lado del backoffice.
>
> Lo que no cambia en ningún caso: el **precio lo resuelve siempre el server** (`priceItems`), venga
> la línea del carrito o de `items`.

```jsonc
{
  // --- Obligatorios ---
  "fulfillmentMethod": "DELIVERY",   // "DELIVERY" | "PICKUP"
  "paymentMethod": "MIXED",          // "CASH" | "TRANSFER" | "MIXED" | "MERCADOPAGO"

  // --- Ubicación: solo si DELIVERY. Hace falta addressText y/o addressMapsUrl ---
  "addressText": "Av. Siempre Viva 742",              // ≤ 300 chars
  "addressMapsUrl": "https://maps.app.goo.gl/xYz",    // ≤ 500, link de Google Maps
  "addressDetails": "rejas grises, timbre 2B",        // ≤ 300, opcional
  "addressLat": -34.6,                                // opcional, junto con Lng
  "addressLng": -58.4,

  // --- Montos: obligatorios si y solo si MIXED ---
  "cashAmount": 20000,
  "transferAmount": 22500,

  // --- Opcional, para cualquier método de pago ---
  "paymentNote": "transfiero el lunes a la mañana"    // ≤ 300
}
```

### Reglas que conviene replicar en el front

| Regla | Qué pasa si no se cumple |
|---|---|
| `DELIVERY` necesita `addressText` **y/o** `addressMapsUrl` | 400 (Zod) |
| `addressLat` y `addressLng` van juntos o no van | 400 (Zod) |
| `addressMapsUrl` tiene que ser de Google Maps (ver hosts abajo) | 400 (Zod) |
| `MIXED` exige `cashAmount` y `transferAmount`, ambos > 0 | 400 (Zod) |
| `CASH`/`TRANSFER` **no** aceptan esos montos | 400 (Zod) |
| `cashAmount + transferAmount` debe igualar el total del carrito | 400 `PAYMENT_AMOUNTS_MISMATCH` |
| El método de pago tiene que estar habilitado para **este tenant** | 400 `PAYMENT_METHOD_NOT_ENABLED` |
| La forma de entrega tiene que estar habilitada para **este tenant** | 400 `FULFILLMENT_METHOD_NOT_ENABLED` |
| `MERCADOPAGO` solo si `GET /store/config` trae `mercadoPagoCheckout: true` | 409 `MERCADOPAGO_ACCOUNT_NOT_CONNECTED` sin cuenta, 400 `PAYMENT_METHOD_NOT_ENABLED` con el cobro apagado |
| `cashChangeFor` solo con `CASH` o `MIXED` | 400 (Zod) |

> [!important] No hardcodees los métodos (2026-07-29)
> Los tres pagos y las dos entregas son los valores *posibles* del sistema, no los que acepta cada
> tienda. Leé `paymentMethodsEnabled` y `fulfillmentMethodsEnabled` de `GET /store/config` y pintá
> solo esos — hay tenants que solo cobran contra entrega. Los dos errores nuevos traen
> `details: { pedido, habilitados }`, que sirve para el mensaje. Una lista vacía significa **todo
> habilitado**. Detalle completo en [FRONTEND_INTEGRATION.md](FRONTEND_INTEGRATION.md).
>
> Lo mismo con la seña: una orden creada por `/store/orders` ahora nace con `requiresDeposit` y
> `depositAmount` si el tenant cobra seña (antes salía siempre en `false`). Si aparece el blocker
> `DEPOSIT_NOT_CONFIRMED`, es eso.

**Hosts aceptados en `addressMapsUrl`:** `maps.app.goo.gl` (el que genera "Compartir ubicación" en
el teléfono), `maps.google.com`, `google.com/maps`, `www.google.com/maps`, `goo.gl/maps`.

> **El total lo manda el server.** Para armar la pantalla del pago mixto necesitás el total del
> carrito, y `GET /store/cart` **no devuelve un campo `total`**: sumalo vos línea por línea
> (`products[].price × products[].quantity` — `price` ya viene con la promo aplicada; `originalPrice`
> es el de lista). Ese es el número contra el que el server valida.
>
> Si entre medio cambió algo (stock, promo, precio), el server rechaza con
> `PAYMENT_AMOUNTS_MISMATCH` y **el carrito no se pierde** (la transacción hace rollback completo):
> el error trae `details: { total, suma }` — mostrale el total real y pedile que reparta de nuevo.

### Respuesta `201`

```jsonc
{
  "message": "Orden creada exitosamente",
  "order": {
    "id": 812,
    // Siempre el nombre del CLIENTE (= contactName): el username de la cuenta si
    // compró logueado, lo que tipeó si no. Nunca el de quien carga la venta.
    "user": "juana",
    "origin": "STORE",
    "status": "NEW",
    "paymentStatus": "PENDING",
    "fulfillmentMethod": "DELIVERY",
    "addressText": "Av. Siempre Viva 742",
    "addressLat": -34.6,
    "addressLng": -58.4,
    "addressDetails": "rejas grises, timbre 2B",
    "addressMapsUrl": "https://maps.app.goo.gl/xYz",
    "paymentMethod": "MIXED",
    "paymentNote": null,
    "cashAmount": 20000,
    "transferAmount": 22500,
    "total": 42500,
    "createdAt": "2026-07-26T13:05:00.000Z",
    "productos": [
      {
        "id": 1, "productId": 7, "variantId": 12,
        "nombre": "Torta chocolate",
        "cantidad": 2, "precio": 12000, "subtotal": 24000,
        "attributes": { "sabor": "chocolate" },
        "note": "sin nueces",
        "combo": null
      }
    ]
  },
  "whatsapp": {
    "url": "https://wa.me/5491155551234?text=Hola!%20Te%20dejo%20mi%20pedido%20%23812...",
    "message": "Hola! Te dejo mi pedido #812\n\n• 2x Torta chocolate — $24.000\n...",
    "phone": "5491155551234"
  }
}
```

### El bloque `whatsapp`

- `url` — deep-link listo para abrir. **Puede venir `null`**: pasa cuando el tenant no tiene
  `socialWhatsapp` ni `contactPhone` cargados en su config. La orden se creó igual — no trates
  `whatsapp: null` como un error, solo no muestres el botón (o mostrá el teléfono del local).
- `message` — el mismo texto sin encodear, por si querés previsualizarlo antes de abrir WhatsApp.
- `phone` — el número destino ya normalizado.

Cómo abrirlo (usá `_blank`; en móvil el SO intercepta el link y abre la app):

```js
const res = await fetch("/store/orders", { method: "POST", /* ... */ });
const data = await res.json();

if (res.ok) {
  vaciarCarritoLocal();               // el server ya lo vació
  irADetalleDeOrden(data.order.id);   // hacelo SIEMPRE, mande o no el WhatsApp
  if (data.whatsapp) window.open(data.whatsapp.url, "_blank");
}
```

> Navegá al detalle de la orden **además** de abrir WhatsApp, no en vez de. Si el cliente cierra
> WhatsApp sin mandar el mensaje, tiene que poder ver su pedido igual (y volver a abrir el link
> desde ahí, si querés guardarlo).

### Errores

| Código | HTTP | Cuándo |
|---|---|---|
| — (Zod) | 400 | body inválido; el detalle viene en `errors` por campo |
| `PAYMENT_AMOUNTS_MISMATCH` | 400 | los montos del mixto no suman el total (trae `details: { total, suma }`) |
| `EMPTY_CART` | 400 | el carrito está vacío |
| `PRODUCT_NOT_FOUND` / `PRODUCT_NOT_AVAILABLE` | 404 / 400 | un producto del carrito ya no existe o se desactivó |
| `VARIANT_NOT_FOUND` / `VARIANT_NOT_AVAILABLE` | 404 / 400 | ídem a nivel variante |
| `INSUFFICIENT_STOCK` | 409 | no alcanza el stock (trae `details` con la línea) |
| `ITEMS_NOT_ALLOWED` | 400 | mandaste `items` (ver el aviso de §2). No hay mensaje que mostrarle a la persona: es un error de programación |

Shape estándar: `{ "error": { "message", "code", "details"? } }`.

---

## 3. Aceptar el pedido (panel admin)

Las órdenes que entran por `/store/orders` nacen con **`origin: "STORE"`** y **sin aceptar**.
**Aceptarlas es apretar "Preparar"** (2026-12-02): no hay un paso de revisión obligatorio antes.

```
PATCH /orders/:id  { "status": "PROCESSING" }   → la pasa a preparación y sella reviewedById/reviewedAt
```

Lo mismo vale si se la pasa directo a `READY` o `COMPLETED`. El ciclo de una orden de la tienda es:

> [confirmar seña o transferencia, si `blockers` lo pide] → **Preparar** → (Lista) → **Entregada**

`POST /orders/:id/review` sigue existiendo, pero como **herramienta para corregir** la orden mientras
está en `NEW` (cantidades, entrega, pago, envío). No mueve `status`. Si se usa, también deja la orden
aceptada.

Las órdenes del bot de WhatsApp (`origin: "BOT"`) nacen sin entrega ni pago, así que `blockers`
las frena con `FULFILLMENT_INCOMPLETE` hasta que alguien las complete con `review`. Las que carga un
admin desde el panel (`POST /orders`) quedan `origin: "ADMIN"` y nacen aceptadas.

Otros guards que el panel tiene que poder resolver antes de producir — y que ahora podés leer sin
intentar la transición, en el campo `blockers` de cualquier respuesta de orden del panel:

| Código | Cómo se destraba |
|---|---|
| `FULFILLMENT_INCOMPLETE` | completar entrega/pago vía `review` (típico en órdenes BOT) |
| `ADDRESS_MISSING` | cargar `addressText` o `addressMapsUrl` vía `review` |
| `TRANSFER_NOT_CONFIRMED` | `POST /orders/:id/confirm-transfer` (solo `TRANSFER`/`MIXED`, y solo si la orden **no** lleva seña) |
| `DEPOSIT_NOT_CONFIRMED` | `POST /orders/:id/confirm-deposit` (solo si la orden lleva seña) |

> **Con seña alcanza la seña** (2026-07-29). Antes, una orden con seña *y* pago por transferencia
> exigía las dos confirmaciones. Hoy no: se produce contra la seña y el saldo se cobra al entregar
> con `confirm-payment`. Los `blockers` de la orden son siempre la fuente de verdad de qué falta.

`POST /orders/:id/review` acepta los mismos campos de entrega/pago que el checkout (todos
opcionales, solo se pisan los que mandás) más `items: [{ id, quantity, note? }]` para corregir
cantidades. **Ojo con el mixto:** si corregís cantidades el total cambia y el desglose viejo deja de
cerrar — mandá `cashAmount`/`transferAmount` nuevos en el mismo request o vas a comer un
`PAYMENT_AMOUNTS_MISMATCH`. Si cambiás el método a `CASH`/`TRANSFER`, el desglose se limpia solo.

---

## 4. Lectura de órdenes

`GET /store/orders`, `GET /store/orders/:id`, `GET /orders/all` y las respuestas de `review`
devuelven los mismos campos de entrega y pago que el 201 de creación: `fulfillmentMethod`,
`addressText`, `addressLat`, `addressLng`, `addressDetails`, `addressMapsUrl`, `paymentMethod`,
`paymentNote`, `cashAmount`, `transferAmount`.

`GET /store/orders/:id` agrega `timeline` (ver
[FRONTEND_ORDER_TRACKING.md](FRONTEND_ORDER_TRACKING.md)) y `GET /orders/all` agrega `origin`,
`reviewedAt`, `transferConfirmedAt`, `requiresDeposit`, `depositAmount` y el bloque de estado del
motor (`blockers`, `canProduce`, `payment`). Ese bloque **solo va en las respuestas del panel**: el
storefront no lo recibe.

---

## 5. Checklist de migración

- [ ] `POST /store/orders` manda `fulfillmentMethod` y `paymentMethod` (antes iba sin body).
- [ ] Pantalla de pago con los tres métodos; si es mixto, dos inputs que sumen el total del carrito.
- [ ] Pantalla de ubicación solo si `DELIVERY`: dirección escrita y/o link de Maps, más un campo de
      referencias (`addressDetails`).
- [ ] Manejar `PAYMENT_AMOUNTS_MISMATCH` mostrando el total actualizado (viene en `details`).
- [ ] Abrir `whatsapp.url` tras el 201, tolerando `whatsapp: null`.
- [ ] Panel admin: botón "Revisar pedido" en las órdenes `NEW` con `origin` `STORE` o `BOT`, y
      mensajes claros para los 409 de la tabla de arriba (mejor: leer `blockers` y no llegar al 409).
- [ ] Panel admin: tras `review` o cualquier `confirm-*`, refrescar con el `status` que devuelve la
      respuesta — la orden puede haber pasado sola a `PROCESSING`.

## Pagar con Mercado Pago (2026-12-10)

Se ofrece cuando `GET /store/config` trae `mercadoPagoCheckout: true`: el comercio conectó su
cuenta, activó el cobro online y la plata entra directo a ella. No sale en `paymentMethodsEnabled`.

1. `POST /store/orders` con `paymentMethod: "MERCADOPAGO"`. La respuesta trae `tracking.token`, como
   cualquier pedido de la tienda.
2. `POST /store/mercadopago/track/:token` (sin login, con `X-Tenant-Slug`) → `201 { init_point, amount }`.
   `amount` es lo que falta cobrar, con el envío incluido.
3. Redirigir al `init_point`. Al volver, la página de seguimiento (`GET /store/orders/track/:token`)
   muestra el pago cuando llegó el aviso: el cobro aparece en el resumen de dinero del pedido.

| Error del paso 2 | Qué significa |
|---|---|
| 409 `PAYMENT_METHOD_NOT_MERCADOPAGO` | El pedido se hizo con otro medio de pago |
| 409 `ORDER_ALREADY_PAID` | Ya entró el pago: no mostrar el botón |
| 409 `ORDER_CANCELLED` | El pedido venció o se canceló |
| 409 `MERCADOPAGO_ACCOUNT_NOT_CONNECTED` | El comercio desconectó la cuenta |
| 502 `PAYMENT_PROCESSING_ERROR` | Mercado Pago no respondió: reintentar |

Pagar no acepta el pedido: la casa lo sigue aceptando a mano, como los demás. Mientras no se pague,
el botón se puede volver a pedir desde la página de seguimiento. El link vence con el pedido sin aceptar,
o a las 24 h si ya se aceptó: hay que pedir uno nuevo cada vez y no guardarlo.
