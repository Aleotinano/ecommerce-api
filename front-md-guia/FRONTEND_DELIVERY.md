---
lado: contrato
---

# Guía frontend: cobro del envío y despacho a repartidores

Dos features nuevas y encadenadas:

- **Cobrar el envío** con precios fijos: uno base, otro opcional por zona y un extra por lejanía, para
  poder mostrar el precio final en el checkout **antes** de confirmar. Reglas en [[Zonas de envío]].
- **Despachar** una orden lista asignándole un repartidor, que recibe el pedido por un link de
  WhatsApp que arma el backend.

> Recordá las dos apps (ver [FRONTEND_INTEGRATION.md](FRONTEND_INTEGRATION.md)):
> - **Panel Admin** → rutas sin prefijo, auth por **cookie** httpOnly.
> - **Storefront** → rutas `/store/*`, auth por **Bearer token** (opcional acá) + header `X-Tenant-Slug`.

---

## 0. El interruptor

Todo cuelga de `TenantConfig.deliveryPricingEnabled` (default `false`). Apagado, la orden DELIVERY nace con
`deliveryFee: null` y el envío se coordina por fuera.

Lo prende el comercio con `PATCH /tenant-config/:id`. Pide local en el mapa, precio base y una zona de entrega o
distancia máxima; si falta algo, `409 DELIVERY_NOT_READY` con `details.missing: ("ORIGIN" | "PRICE" | "AREA")[]`.

El discriminante es el campo `pricing` de la cotización: `"MANUAL"` es apagado; `"FIXED"`, prendido.

> **Cambió el 2026-12-29.** Se fueron los escalones: `"TIERS"`, `tier`, `effectiveKm`, `PUT /delivery/tiers` y
> `DELIVERY_PRICING_NOT_CONFIGURED`. `GET /delivery/tiers` devuelve `[]` hasta que salga el panel nuevo.

---

## 1. Tipados

```ts
// ── Cotización ───────────────────────────────────────────────────────────────

/** "FIXED" = el comercio cobra el envío. "MANUAL" = se coordina por fuera. */
type DeliveryPricingMode = "FIXED" | "MANUAL";

interface DeliveryQuote {
  pricing: DeliveryPricingMode;
  /** Lo que se va a cobrar de envío. `null` si "MANUAL"; `0` si aplicó envío gratis. */
  fee: number | null;
  /** true cuando el subtotal cruzó `freeFrom` y el envío quedó bonificado. */
  freeApplied: boolean;
  /** `fee` incluye el extra por lejanía. */
  farApplied: boolean;
  /** Km en línea recta desde el local, con un decimal. `null` si "MANUAL". */
  distanceKm: number | null;
  /** `null` si el comercio no usa zonas, solo distancia máxima. */
  zone: { id: number; name: string } | null;
  /** Umbral de envío gratis del tenant, o `null` si no tiene. */
  freeFrom: number | null;
  currency: string; // "ARS"
}

/** Solo `POST /delivery/quote`, la del panel. */
interface AdminDeliveryQuote extends DeliveryQuote {
  /** `false`: el cobro está apagado y esto es una prueba. */
  enabled: boolean;
}

type ZoneColor = "BLUE" | "ORANGE" | "VIOLET" | "GREEN" | "PINK" | "CYAN";

interface DeliveryZone {
  id: number;
  name: string;           // hasta 60
  delivers: boolean;      // false = «No entregás». No se edita
  price: number | null;   // null = el precio base. 0 = gratis. Siempre null en «No entregás»
  color: ZoneColor | null; // null solo en «No entregás»
  departments: string[];  // códigos INDEC de 5 dígitos
  shape: GeoJSON.Polygon | GeoJSON.MultiPolygon; // hasta 10.000 puntos y 300 KB
  isActive: boolean;
}

/** `details` de OUT_OF_DELIVERY_RANGE. En la tienda viene solo `suggest`. */
interface OutOfRangeDetails {
  suggest: "PICKUP";
  reason?: "NO_DELIVERY_ZONE" | "MAX_DISTANCE" | "PAUSED_ZONE" | "OUTSIDE_ZONES";
  zone?: { id: number; name: string } | null;
}

// Request bodies
interface StoreDeliveryQuoteBody { lat: number; lng: number }          // storefront — estricto
interface AdminDeliveryQuoteBody { lat: number; lng: number; itemsTotal?: number } // panel

// ── Bloque de entrega en la orden ────────────────────────────────────────────

/**
 * Derivado, NO una columna ni un enum propio en la base: no existe una acción
 * que confirme "el repartidor salió" separada de asignarlo, porque acá no se
 * despacha a nadie hasta que está para llevarse el pedido — dispatch y salida
 * son el mismo instante. `null` = no aplica (PICKUP, o una DELIVERY cancelada).
 */
type DeliveryStatus = "PENDING" | "EN_ROUTE" | "DELIVERED" | null;

interface OrderFulfillment {
  fulfillmentMethod: "PICKUP" | "DELIVERY" | null;
  deliveryStatus: DeliveryStatus;
  addressText: string | null;
  addressLat: number | null;
  addressLng: number | null;
  addressDetails: string | null;
  addressMapsUrl: string | null;

  /** NUEVO. Envío pactado. `null` = no se cobró. `0` = bonificado. */
  deliveryFee: number | null;
  /** NUEVO. Derivado: `total - (deliveryFee ?? 0)`. Mercadería sola. */
  itemsSubtotal: number;

  paymentMethod: "CASH" | "TRANSFER" | "MIXED" | null;
  paymentNote: string | null;
  cashAmount: number | null;
  transferAmount: number | null;
  cashChangeFor: number | null;
  contactName: string | null;
  contactPhone: string | null;
}

// ── Repartidores ─────────────────────────────────────────────────────────────

interface Courier {
  id: number;
  name: string;
  phone: string;      // normalizado E.164 sin "+", ej. "5492644111111"
  isActive: boolean;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

interface CreateCourierBody { name: string; phone: string; notes?: string | null }
interface UpdateCourierBody { name?: string; phone?: string; isActive?: boolean; notes?: string | null }

// ── Despacho ─────────────────────────────────────────────────────────────────

interface CourierWhatsapp {
  url: string;      // https://wa.me/<phone>?text=<mensaje>
  message: string;  // el texto ya redactado, por si querés previsualizarlo
  phone: string;
}

interface DispatchedOrder {
  id: number;
  courier: Pick<Courier, "id" | "name"> | null;
  dispatchedAt: string | null;
  courierWhatsapp: CourierWhatsapp | null;
}

interface DispatchBody { courierId: number }

// ── Hoja de ruta ─────────────────────────────────────────────────────────────

interface RouteStop {
  id: number;                      // id de la orden
  contactName: string | null;
  contactPhone: string | null;
  addressText: string | null;
  addressDetails: string | null;
  addressLat: number | null;
  addressLng: number | null;
  addressMapsUrl: string | null;
  total: number;
  deliveryFee: number | null;
  /** Cuánto cobrar EN EFECTIVO al entregar. `0` = ya está pagado. */
  collect: number;
  /** Link individual a Maps: el del cliente, o uno derivado de las coords, o búsqueda por texto. */
  mapsUrl: string | null;
}

interface CourierRoute {
  courier: { id: number; name: string; phone: string };
  order: "nearest" | "farthest";
  /** Las paradas con coordenada, ya ordenadas. */
  stops: RouteStop[];
  /** Las que no tienen coordenada (mostrador, bot): van aparte, sin orden de recorrido. */
  unlocated: RouteStop[];
  /** `null` si el tenant no cargó el origen o no hay ninguna parada ubicable. */
  route: { url: string; included: number; omitted: number } | null;
  /** `null` sin entregas o sin teléfono usable. */
  whatsapp: CourierWhatsapp | null;
}

// ── Aviso de la revisión ─────────────────────────────────────────────────────

/** Solo en la respuesta de `POST /orders/:id/review`. No es un campo de Order. */
interface DeliveryWarning {
  code: "OUT_OF_DELIVERY_RANGE";
  message: string;
  details: OutOfRangeDetails;
}
```

Todos los números que representan dinero son `number` planos (no strings, no centavos): el backend
redondea a 2 decimales con `roundMoney`.

---

## 2. Checkout del cliente (storefront)

### 2.1 La secuencia

```
1. El usuario elige DELIVERY
2. El usuario da su ubicación        → lat/lng  (ver 2.2)
3. POST /store/delivery/quote        → fee, farApplied, zone
4. Mostrar: subtotal + envío = total
5. Armar el pago con ESE total       → cashAmount/transferAmount/cashChangeFor
6. POST /store/orders                → el backend recalcula y valida
```

El paso 3 **no puede saltarse ni diferirse**: los pasos 5 y 6 dependen de su resultado.

### 2.2 Conseguir `lat`/`lng`

Con el flag prendido, `POST /store/orders` con `fulfillmentMethod: "DELIVERY"` **rechaza con 400
`DELIVERY_COORDS_REQUIRED`** si no vienen `addressLat` **y** `addressLng`. Antes alcanzaba con
`addressText` o `addressMapsUrl` solos; para el checkout web ya no.

**Ojo con el link de Google Maps.** `addressMapsUrl` sigue existiendo y sigue siendo válido, pero un
link `https://maps.app.goo.gl/aB3xY9` **no contiene coordenadas** — es un acortador con un id opaco.
El backend no lo resuelve (ver el comentario en `modules/orders/orders.schema.js`), así que ese link **no
sirve** para cotizar ni para pasar el guard. Es un dato de contacto, no una ubicación.

Las formas que sí funcionan, en orden de conveniencia:

| Cómo | Costo | Nota |
|---|---|---|
| `navigator.geolocation.getCurrentPosition()` | $0 | Un permiso del navegador. El caso real: la persona pide desde su casa |
| Pin arrastrable sobre un mapa (Leaflet + OSM) | $0 | Sin API key. Para corregir cuando el GPS cae en la casa del vecino |
| Places Autocomplete (Google) | ~$2,83/1000 | Entra en los 10k/mes gratis, pero requiere key y tarjeta |

Lo natural es combinar las dos primeras: botón *"usar mi ubicación"* → cae un pin → el usuario lo
acomoda arrastrándolo. Para pintar el local en el mismo mapa, `GET /tenant-config` ya expone
`deliveryOriginLat` / `deliveryOriginLng`.

**No hay fallback server-side.** Si no conseguís una coordenada, el pedido DELIVERY no se puede
confirmar: ofrecé `PICKUP`.

### 2.3 Cotizar — `POST /store/delivery/quote`

Pública (sin auth obligatoria: el checkout de invitado también tiene que poder cotizar). Requiere
`X-Tenant-Slug`. El tenant tiene que estar en modo `SHOP` (404 `STORE_MODE_MENU` si es `MENU`, el
mismo guard que `/store/cart` y `/store/orders`).

```http
POST /store/delivery/quote
X-Tenant-Slug: mesa-dulce
Content-Type: application/json

{ "lat": -34.61, "lng": -58.38 }
```

**El body es estricto: solo `lat` y `lng`.** Mandar cualquier otro campo —`itemsTotal` incluido—
devuelve 400. El subtotal de mercadería lo lee el backend del carrito real (por la cookie de
invitado o por el Bearer) y lo pricea server-side, para que `deliveryFreeFrom` no se pueda gamear
desde el cliente.

**200 — el tenant cobra el envío:**
```json
{
  "pricing": "FIXED",
  "fee": 2800,
  "freeApplied": false,
  "farApplied": true,
  "distanceKm": 9.6,
  "zone": { "id": 4, "name": "Rawson" },
  "currency": "ARS",
  "freeFrom": 30000
}
```

**200 — el tenant NO cobra el envío.** Comportate como siempre: no muestres
línea de envío, no sumes nada.
```json
{ "pricing": "MANUAL", "fee": null, "freeApplied": false, "farApplied": false,
  "distanceKm": null, "zone": null, "currency": "ARS", "freeFrom": null }
```

> **Recotizá cuando cambie el carrito.** El `fee` depende del subtotal por culpa de
> `deliveryFreeFrom`: si el usuario agrega un producto más y cruza el umbral, el envío pasa a `0` y
> `freeApplied` a `true`. Si no recotizás, le cobrás un envío que el backend no va a cobrar y el
> pago mixto no cierra. Recotizá también, obviamente, cuando mueva el pin.

### 2.4 Confirmar — lo que se rompe si no lo mirás

`Order.total` ahora es **mercadería + envío**. Todo lo que el backend valida contra el total tiene
que cerrar contra ese número, no contra el subtotal del carrito.

**Pago MIXED.** `cashAmount + transferAmount` tiene que dar `itemsSubtotal + fee`. Si sumás solo los
precios del carrito, el checkout rebota con **400 `PAYMENT_AMOUNTS_MISMATCH`**.

```ts
const quote = await quoteDelivery({ lat, lng });
const fee = quote.fee ?? 0;
const total = cartSubtotal + fee;

// MIXED
await createOrder({
  fulfillmentMethod: "DELIVERY",
  addressLat: lat, addressLng: lng, addressText,
  paymentMethod: "MIXED",
  cashAmount: 5000,
  transferAmount: total - 5000,   // ← contra el total CON envío
});
```

**Vuelto (`cashChangeFor`).** Tiene que cubrir la parte en efectivo del total **con** envío. Si
mandás un monto que alcanzaba para la mercadería sola, rebota con **400 `CASH_CHANGE_TOO_LOW`**.

**El `fee` no se manda.** No existe campo de envío en `POST /store/orders`: el cliente nunca fija
precios. El backend recalcula la cotización con las coordenadas que le mandaste y escribe él el
`deliveryFee`. Vos usás el `fee` de la cotización solo para **mostrar** y para **armar el desglose
de pago**.

**La orden que vuelve trae el desglose:**

| Campo | Qué es |
|---|---|
| `deliveryFee` | El envío pactado. `null` = no se cobró. `0` = bonificado y calculado |
| `itemsSubtotal` | Mercadería sola, derivada: `total - (deliveryFee ?? 0)` |
| `total` | **Incluye el envío.** Es lo que el cliente paga |

### 2.5 Fuera de zona

**400 `OUT_OF_DELIVERY_RANGE`** — el comercio no entrega en esa dirección. No dice por qué:

```json
{
  "error": {
    "message": "La dirección está fuera de la zona de envío",
    "code": "OUT_OF_DELIVERY_RANGE",
    "details": { "suggest": "PICKUP" }
  }
}
```

Lo devuelven **los dos** endpoints: la cotización y también `POST /store/orders` (que corta antes de
tocar el stock o vaciar el carrito). Mostralo y **ofrecé cambiar a retiro en el local**, en vez de
dejar al usuario reintentando la misma dirección: `details.suggest` está justamente para eso.

---

## 3. Panel admin

### 3.1 Envíos

**Precio y alcance**, por `PATCH /tenant-config/:tenantId`: `deliveryPricingEnabled`, `deliveryBasePrice`,
`deliveryFarKm` y `deliveryFarExtra`, `deliveryMaxKm`, `deliveryFreeFrom`, `deliveryOriginLat`/`Lng` (las dos o ninguna).

- **Precio:** `(zone.price ?? deliveryBasePrice) + (km > deliveryFarKm ? deliveryFarExtra : 0)`. Sin redondeo.
- **Extra por lejanía:** los dos campos van siempre juntos en el mismo `PATCH`, con valor o en `null`; si no, `400`. Los km son en
  línea recta, como los de `deliveryMaxKm`: en el mapa es un círculo.
- El extra vale para la dirección, no para la zona. Mostrar los dos precios de una zona que quede partida o entera pasando el
  círculo, para que el comercio no cobre la distancia dos veces.

**Zonas**, en `/delivery/zones`. Leer: `configuracion`, `despacho` u `ordenes`. Escribir: `configuracion`.

```json
{ "name": "Capital", "delivers": true, "price": 1500, "color": "BLUE", "departments": ["70028"],
  "shape": { "type": "Polygon", "coordinates": [[[-68.56, -31.57], [-68.48, -31.57], [-68.48, -31.49], [-68.56, -31.57]]] } }
```

- `POST` y `PATCH` devuelven `{ zone }`. `PATCH` acepta cualquier campo menos `delivers`.
- `PUT /delivery/zones/order` con `{ "zoneIds": [3, 1, 2] }` guarda el orden de la lista. Las nuevas van al final. No cambia lo
  que se cobra.
- `DELETE` devuelve `{ deliveryPricingEnabled }`: borrar la última zona de entrega sin distancia máxima apaga el cobro.
- `409 DELIVERY_ZONE_OVERLAP` con `details.zone` si pisa a otra del mismo tipo, aunque esté pausada. El panel ya frena en el
  borde al editar; esto cubre dos pestañas abiertas.
- Completar los huecos de hasta 300 m entre vecinas lo hace el panel. La API guarda la forma como llega.

**Probar una dirección**, con `POST /delivery/quote` (`{ lat, lng, itemsTotal? }`): anda con el cobro apagado si la
configuración está completa, y si no se entrega dice por qué en `details.reason` y `details.zone`.

**Límites de los departamentos.** Un archivo por provincia, listos en `producto/registro/_herramientas/limites-ign/salida`:
`provincias.json` es `{ code, name, bbox }[]` y `<code>.json` es `{ id, name, shape }[]`. Van como archivos estáticos del panel,
que baja solo la provincia del local. `id` es lo que se manda en `departments`.

### 3.2 Repartidores — `/couriers`

| Método | Ruta | Rol | Qué hace |
|---|---|---|---|
| `GET` | `/couriers?isActive=true` | `ADMIN`/`STAFF` | Lista. El filtro es opcional |
| `GET` | `/couriers/:id` | `ADMIN`/`STAFF` | Detalle |
| `GET` | `/couriers/:id/route` | `ADMIN`/`STAFF` | Su hoja de ruta — ver 3.6 |
| `POST` | `/couriers` | `ADMIN`/`STAFF` | Alta: `{ name, phone, notes? }` |
| `PATCH` | `/couriers/:id` | `ADMIN`/`STAFF` | Parcial, incluye `isActive` |
| `DELETE` | `/couriers/:id` | `ADMIN`/`STAFF` | Borra |

El `phone` se normaliza server-side con la característica del tenant, igual que el teléfono del
cliente: mandá lo que la persona escribió (`"264 677 9473"`) y el backend lo devuelve como
`"5492646779473"`.

- **400 `INVALID_COURIER_PHONE`** — no se pudo normalizar. Es el error a mostrar pegado al campo.
- **409 `COURIER_PHONE_ALREADY_EXISTS`** — ya hay un repartidor con ese número en el tenant.
- **409 `COURIER_HAS_ORDERS`** — tiene órdenes despachadas. **No se puede borrar**: ofrecé
  `PATCH { isActive: false }` en su lugar. Manejá este error mostrando esa alternativa, no como un
  fallo genérico.

Un repartidor inactivo sigue existiendo y sigue apareciendo en las órdenes que llevó; solo no se le
pueden asignar órdenes nuevas.

### 3.3 La orden ahora tiene desglose

`GET /orders/:id` y el listado del backoffice traen `deliveryFee` e `itemsSubtotal` dentro del
bloque de entrega. Donde hoy mostrás un total, ahora podés mostrar:

```
Mercadería   $12.000     ← itemsSubtotal
Envío         $1.500     ← deliveryFee  (null = "a coordinar", 0 = "bonificado")
─────────────────────
Total        $13.500     ← total
```

Los tres estados de `deliveryFee` son distintos y conviene que se vean distintos:

- `null` → *"Envío a coordinar"*. Retiro, tenant sin cobro, orden vieja, o venta de mostrador/bot
  que nadie cargó todavía.
- `0` → *"Envío bonificado"*. Se calculó y dio cero.
- `> 0` → el monto.

**`deliveryStatus`** es otro campo del mismo bloque, y resuelve algo distinto: no cuánto cuesta el
envío, sino en qué parte del camino está.

| Valor | Cuándo |
|---|---|
| `null` | No aplica: es PICKUP, o una DELIVERY cancelada |
| `"PENDING"` | Es DELIVERY y todavía no tiene repartidor asignado |
| `"EN_ROUTE"` | Tiene `courier` asignado y la orden no está COMPLETED |
| `"DELIVERED"` | La orden pasó a COMPLETED |

Es un campo **derivado** — no hay una acción de "confirmar salida" separada de despachar, así que
`EN_ROUTE` empieza exactamente en el momento del dispatch. Sirve para un badge de estado en el
tracking del cliente (*"Tu pedido está en camino"*) sin tener que cruzar `courier` + `status` vos
mismo en el front.

### 3.4 Revisión — cargar el envío a mano

`POST /orders/:id/review` acepta un campo nuevo, **`deliveryFee`**, que no existe en la creación:
el cliente nunca fija precios, el admin sí. Es el camino para las ventas de mostrador y del bot, que
no cotizan solas porque no piden ubicación.

La regla del backend es: **el envío se toca solo si algo del envío se tocó en este review.**

| Qué mandás | Qué hace el backend |
|---|---|
| `deliveryFee: 2000` | Gana el manual. Se guarda tal cual |
| `deliveryFee: null` | Limpia el envío explícitamente |
| `fulfillmentMethod: "PICKUP"` | Fuerza `deliveryFee: null` (lo exige un CHECK de la DB) |
| `addressLat`/`addressLng` nuevos | **Recotiza solo**, si el tenant cobra el envío |
| Nada de lo anterior | **No lo toca.** Esto es lo que protege a las órdenes viejas |

En todos los casos el backend recompone `total` y, si la orden lleva seña, recalcula
`depositAmount` sobre el total nuevo.

**`deliveryWarning`.** Si el review intentó recotizar y no pudo (la dirección nueva quedó fuera de
zona), **no falla**: el review es la herramienta con la que el admin *arregla* un
pedido, y voltearlo con un 400 lo dejaría sin salida. Deja el envío como estaba y agrega a la
respuesta:

```json
{ "deliveryWarning": { "code": "OUT_OF_DELIVERY_RANGE",
                       "message": "La dirección está fuera de la zona de envío",
                       "details": { "suggest": "PICKUP", "reason": "OUTSIDE_ZONES", "zone": null } } }
```

Mostralo como un aviso amarillo, no como un error: *"la dirección nueva está fuera de zona, el
envío quedó en $X — revisalo a mano"*. Viene `null` en el resto de las respuestas de orden.

### 3.5 Despachar — `POST /orders/:id/dispatch`

```json
{ "courierId": 12 }
```

**No es un cambio de estado.** No está en el enum `OrderStatus`, no dispara el email de cambio de
estado y no suma una fila al timeline. Un pedido puede estar `READY` sin repartidor, y uno
despachado sigue `READY` hasta `COMPLETED`. Mostralo como un dato aparte —un badge *"En camino con
Juan"*— y **no** como un paso del semáforo de estados.

Reusa las mismas precondiciones que pasar a `PROCESSING`/`READY`: si la orden no está lista para
producirse, el despacho devuelve el mismo `409` que te daría el cambio de estado
(`DEPOSIT_NOT_CONFIRMED`, `TRANSFER_NOT_CONFIRMED`, `ADDRESS_MISSING`…). Además exige que la orden
ya esté aceptada (`409 ORDER_NOT_REVIEWED` si es de la tienda y nadie la pasó a preparación). O
sea que el botón *Despachar* se habilita bajo las mismas condiciones que ya usás para *Marcar como
listo*.

**200:**
```json
{
  "message": "Orden despachada",
  "order": {
    "id": 123,
    "courier": { "id": 12, "name": "Juan Reparto" },
    "dispatchedAt": "2026-09-04T18:30:00.000Z",
    "courierWhatsapp": {
      "url": "https://wa.me/5492644111111?text=...",
      "message": "Pedido #123\n\n...",
      "phone": "5492644111111"
    }
  }
}
```

`courierWhatsapp.url` es el botón *"Enviar por WhatsApp"*: un deep-link con el pedido ya redactado
(items, dirección, mapa, y **cuánto cobrar** — la parte en efectivo pendiente, o "ya está pagado" si
la transferencia está confirmada). Abrilo en una pestaña nueva; no hay envío automático, lo aprieta
el admin.

Puede venir `null` si el teléfono del repartidor no normalizó (no debería, el alta lo valida): en ese
caso el despacho igual quedó registrado, mostrá el resto de los datos sin el botón.

Otros errores: **404 `COURIER_NOT_FOUND`** (inexistente o de otro tenant), **409
`COURIER_INACTIVE`**, **409 `ORDER_NOT_DELIVERY`** (la orden es PICKUP), **409
`ORDER_ALREADY_COMPLETED`** / **`ORDER_ALREADY_CANCELLED`**.

**Idempotencia:** despachar dos veces al mismo repartidor devuelve 200 sin cambiar `dispatchedAt`
(cubre el doble click). Despachar a **otro** repartidor reemplaza al anterior y pisa el sello — es el
camino para *"el que iba a salir no puede, sale otro"*.

`GET /orders/:id` trae `courier`, `dispatchedAt` y `courierWhatsapp` con la misma forma, para que el
botón siga ahí después de recargar el panel. Antes de despachar, los tres vienen `null`.

El **listado** del backoffice también trae `courier` (solo `{ id, name }`, sin teléfono) y
`dispatchedAt`, así que el badge *"En camino con Néstor"* se puede pintar en el tablero sin pedir el
detalle de cada fila. `courierWhatsapp` **no** está en el listado: para eso está la hoja de ruta.

### 3.6 Hoja de ruta — `GET /couriers/:id/route`

Un repartidor con cuatro entregas no debería recibir cuatro WhatsApp sueltos. Este endpoint devuelve
**todas** las entregas que tiene encima ahora mismo, ordenadas para recorrerlas, y **un** link de
Google Maps con el viaje completo.

| Query | Qué hace |
|---|---|
| `?order=nearest` | Arranca cerca del local y se va alejando. **Es el default** |
| `?order=farthest` | Va derecho a la entrega más lejana y vuelve repartiendo: termina cerca del local, listo para la próxima tanda |

Cualquier otro valor devuelve 400.

Son dos ordenamientos **por distancia al local**, no la ruta más corta: eso es el problema del
viajante y Google no lo resuelve gratis. Maps respeta el orden que le damos.

**Qué órdenes entran:** las despachadas a ese repartidor que todavía no están `COMPLETED` ni
`CANCELLED`. Es lectura pura, no marca nada — volver a pedirla después de cancelar un pedido
devuelve la lista al día.

```json
{
  "courier": { "id": 12, "name": "Néstor", "phone": "5492644123456" },
  "order": "nearest",
  "stops": [
    { "id": 8, "contactName": "Alejandro", "addressText": "Entre Ríos 1531",
      "addressLat": -31.5516, "addressLng": -68.5253, "total": 16640,
      "deliveryFee": 1500, "collect": 16640, "mapsUrl": "https://..." }
  ],
  "unlocated": [ { "id": 7, "contactName": null, "addressText": "Rivadavia 480", "collect": 6750, "mapsUrl": "https://..." } ],
  "route": { "url": "https://www.google.com/maps/dir/?api=1&origin=...", "included": 3, "omitted": 0 },
  "whatsapp": { "url": "https://wa.me/549...?text=...", "message": "Hola Néstor, tenés 4 entregas...", "phone": "549..." }
}
```

Tres botones distintos salen de acá: la **lista** (`stops` + `unlocated`), **"Ver ruta en Maps"**
(`route.url`) y **"Enviar ruta por WhatsApp"** (`whatsapp.url`).

Lo que hay que tener en cuenta:

- **`unlocated` va aparte a propósito.** Son las órdenes sin `lat`/`lng` (mostrador, bot): no se
  pueden ordenar por cercanía ni entrar al link del viaje. Mostralas en una sección separada, no
  intercaladas — si las mezclás, el repartidor va a leer la secuencia como un recorrido.
- **`route` puede ser `null`** si el tenant no cargó `deliveryOriginLat`/`Lng`, o si ninguna parada
  tiene coordenada. En ese caso `stops` viene sin ordenar y solo quedan los links individuales.
- **`route.omitted > 0`** significa que había más de 10 paradas: Google permite 9 waypoints más el
  destino. El link cubre las primeras 10 y el mensaje ya lo avisa, pero mostralo en el panel también.
- **`collect` es efectivo.** `0` significa "ya está pagado" (transferencia confirmada), y en una
  MIXED es solo la parte pactada en efectivo, no el total.
- **`whatsapp` es `null`** si el repartidor no tiene entregas: no ofrezcas el botón en ese caso.
- **Exige `ADMIN`/`STAFF`**, aunque sea lectura: la respuesta junta el domicilio, el teléfono y
  cuánto se le cobra a cada cliente con un pedido en la calle. `POST /login` no filtra por rol, así
  que un CUSTOMER registrado también tiene cookie válida — por eso el guard no puede ser solo
  `verifyToken`. Mismo criterio que `GET /orders/all`.

El mensaje **no lista los productos**, a diferencia del link por orden: al repartidor le importa
dónde, cuánto cobrar y cómo llegar, y el texto viaja URL-encoded dentro del `wa.me` — con diez
entregas y los items de cada una, el link se vuelve inmanejable.

---

## 4. Errores, todos juntos

| Código | HTTP | Dónde | Qué mostrar |
|---|---|---|---|
| `DELIVERY_COORDS_REQUIRED` | 400 | `POST /store/orders` | "Necesitamos tu ubicación para calcular el envío" |
| `OUT_OF_DELIVERY_RANGE` | 400 | quote, `POST /store/orders` | Fuera de zona + ofrecer PICKUP |
| `PAYMENT_AMOUNTS_MISMATCH` | 400 | `POST /store/orders` | Bug del front: el MIXED no sumó el envío |
| `CASH_CHANGE_TOO_LOW` | 400 | `POST /store/orders` | El vuelto no cubre mercadería + envío |
| `ORDER_ALREADY_COMPLETED` | 409 | dispatch | La orden ya se cerró: no hay nada que despachar |
| `ORDER_ALREADY_CANCELLED` | 409 | dispatch | Ídem, cancelada |
| `INVALID_DELIVERY_FEE` | 400 | review | Envío negativo |
| `DELIVERY_NOT_READY` | 409 | `PATCH /tenant-config` | Qué falta para cobrar, según `details.missing` |
| `DELIVERY_ZONE_OVERLAP` | 409 | `POST`/`PATCH /delivery/zones` | Pisa a `details.zone.name` |
| `DELIVERY_ZONE_NOT_FOUND` | 404 | `PATCH`/`DELETE /delivery/zones` | Ya no existe: refrescar la lista |
| `INVALID_COURIER_PHONE` | 400 | `POST`/`PATCH /couriers` | Teléfono ilegible |
| `COURIER_PHONE_ALREADY_EXISTS` | 409 | `POST`/`PATCH /couriers` | Ya existe ese número |
| `COURIER_HAS_ORDERS` | 409 | `DELETE /couriers/:id` | Ofrecer desactivar en vez de borrar |
| `COURIER_NOT_FOUND` | 404 | dispatch, `GET /couriers/:id` | — |
| `COURIER_INACTIVE` | 409 | dispatch | "Ese repartidor está desactivado" |
| `ORDER_NOT_DELIVERY` | 409 | dispatch | Solo se despachan pedidos con envío |

---

## 5. Checklist

**Storefront**
- [ ] Capturar `lat`/`lng` reales (geolocalización y/o pin arrastrable). El link de Maps **no** sirve
- [ ] Cotizar con `POST /store/delivery/quote` al elegir DELIVERY y al mover el pin
- [ ] Recotizar cuando cambie el carrito (`freeFrom`)
- [ ] Mostrar subtotal + envío = total, con los tres estados del `fee`
- [ ] Sumar el `fee` al armar `cashAmount` / `transferAmount` en MIXED
- [ ] Sumar el `fee` al validar `cashChangeFor`
- [ ] Manejar `OUT_OF_DELIVERY_RANGE` ofreciendo PICKUP
- [ ] Soportar `pricing: "MANUAL"` sin mostrar nada de envío

**Panel**
- [ ] Página de Envíos: precio, distancia máxima, zonas y probar una dirección
- [ ] Origen del local en Envíos, marcado en el mapa
- [ ] CRUD de repartidores, con desactivar como alternativa a borrar
- [ ] Desglose mercadería / envío / total en el detalle y el listado
- [ ] Campo de envío manual en la revisión, y el aviso `deliveryWarning`
- [ ] Botón *Despachar* con selector de repartidor activo
- [ ] Botón *Enviar por WhatsApp* con `courierWhatsapp.url`
- [ ] Badge *"En camino con X"* en el tablero (`courier` + `dispatchedAt` del listado)
- [ ] Pantalla de hoja de ruta por repartidor, con el switch `nearest` / `farthest`
- [ ] Sección aparte para `unlocated`, y aviso cuando `route.omitted > 0`
