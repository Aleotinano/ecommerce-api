---
tags: [servicio, dominio/envios, dominio/ordenes]
estado: en-curso
ultima-revision: 2026-12-29
lado: backend
---

# Zonas de envío

Cuánto cobra el comercio por enviar y hasta dónde llega. Código en `modules/shipping`; el puente con el
pedido está en `modules/orders/lib/delivery-fee.js`. Decisiones en [[Repartidores y zonas de envío]].

## Precio

Todos son montos fijos, tal cual los escribe el comercio:

- **Base:** `TenantConfig.deliveryBasePrice`. Es obligatorio para cobrar.
- **De la zona:** `DeliveryZone.price`, opcional. Reemplaza al base; en `null` vale el base, y `0` es gratis.
- **Extra por lejanía:** a más de `deliveryFarKm` del local se suma `deliveryFarExtra`. Van los dos o ninguno. Depende de la
  dirección y no de la zona, porque una zona grande tiene partes cerca y lejos.
- **Gratis:** `deliveryFreeFrom`, gratis desde ese monto de mercadería. El pedido guarda `0`, que no es «a coordinar» (`null`).

Los km son en línea recta, como los de la distancia máxima: en el mapa es un círculo. `deliveryDistanceFactor` ya no entra en el
precio; el panel publicado lo usa para mostrar km aproximados y se borra con el panel nuevo.

## Dónde entrega

En este orden:

1. Dentro de una zona «no entregás» activa: no. Gana siempre.
2. Más lejos que `deliveryMaxKm`: no. Es en línea recta desde el local y es opcional.
3. Sin ninguna zona de entrega y con distancia máxima: sí, en todo el círculo.
4. Con zonas de entrega: solo adentro de una activa. A 10 metros o menos del borde cuenta como adentro.

Una zona pausada no cuenta. Si están todas pausadas no se entrega en ningún lado, aunque haya distancia máxima.

Dos zonas del mismo tipo no se pueden pisar, ni estando pausadas (`lib/overlap.js`). Compartir el borde vale, y se
toleran unos metros de redondeo. «No entregás» sí va encima de una de entrega.

## Prender el cobro

`deliveryPricingEnabled` lo edita el comercio y es el único interruptor. Pide tres cosas: el local en el mapa, el precio
base, y al menos una zona de entrega o una distancia máxima. Si falta algo da `409 DELIVERY_NOT_READY` con
`details.missing` (`ORIGIN`, `PRICE`, `AREA`), al prenderlo y al borrar uno de esos datos con el cobro prendido.

Borrar la última zona de entrega sin distancia máxima lo apaga. Pausarlas todas, no.

## En el pedido

- **La tienda se corta** fuera de zona, antes de tocar stock. El mostrador y la revisión siguen, sin precio de envío y con
  `deliveryWarning`.
- Quedan guardados `deliveryFee` y `deliveryZoneName`: cambiar la zona o el precio no toca los pedidos tomados.
- Con el cobro prendido, la tienda exige coordenadas (`DELIVERY_COORDS_REQUIRED`).
- El cliente no ve el motivo ni el nombre de una zona donde no se entrega. El comercio, sí.

## Rutas

Leer y probar una dirección: `configuracion`, `despacho` u `ordenes`. Escribir: `configuracion`.

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/delivery/zones` | Lista, en el orden que eligió el comercio |
| POST | `/delivery/zones` | Crea → 201 `{ zone }` |
| PUT | `/delivery/zones/order` | `{ zoneIds }` en el orden nuevo. Solo cambia cómo se listan, no lo que se cobra |
| PATCH | `/delivery/zones/:zoneId` | Cualquier campo menos `delivers` → `{ zone }` |
| DELETE | `/delivery/zones/:zoneId` | `{ deliveryPricingEnabled }`, por si era la última |
| POST | `/delivery/quote` | Probar una dirección desde el panel, también con el cobro apagado |
| POST | `/store/delivery/quote` | Cotización de la tienda |
| GET | `/delivery/tiers` | `[]`. El panel publicado todavía la pide; se borra con el panel nuevo |

Una zona es `{ id, name, delivers, price, color, departments, shape, isActive }`:

- `color`: `BLUE`, `ORANGE`, `VIOLET`, `GREEN`, `PINK` o `CYAN`. Obligatorio si entrega, `null` si no.
- `departments`: códigos INDEC de 5 dígitos de los que salió. Es un recordatorio para volver al límite; no decide nada.
- `shape`: `Polygon` o `MultiPolygon` de GeoJSON, puntos `[lng, lat]`, con huecos. Hasta 10.000 puntos y 300 KB, que
  alcanza para la provincia de Buenos Aires entera.

Respuestas de ejemplo en [[FRONTEND_DELIVERY]].

## Errores propios

- `DELIVERY_NOT_READY` (409): falta algo para cobrar. `details.missing`.
- `DELIVERY_ZONE_OVERLAP` (409): pisa a otra del mismo tipo. `details.zone`.
- `OUT_OF_DELIVERY_RANGE` (400): `details.suggest: "PICKUP"`; en el panel, además `reason` (`NO_DELIVERY_ZONE`,
  `MAX_DISTANCE`, `PAUSED_ZONE`, `OUTSIDE_ZONES`) y `zone`.
- `DELIVERY_ZONE_NOT_FOUND` (404).
