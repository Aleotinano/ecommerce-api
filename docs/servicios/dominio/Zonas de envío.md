---
tags: [servicio, dominio/envios, dominio/ordenes]
estado: en-curso
ultima-revision: 2026-12-26
lado: backend
---

# Zonas de envío

El comercio dibuja hasta dónde entrega y cuánto cobra en cada parte. Código en `modules/shipping`;
el puente con el pedido está en `modules/orders/lib/delivery-fee.js`.

## Reglas

- `TenantConfig.deliveryZonesEnabled` (default `false`, **lo edita el comercio**) prende el corte por
  zonas y manda sobre `deliveryPricingEnabled`. Apagado, todo sigue igual aunque haya zonas dibujadas.
- El punto se busca entre las zonas activas. Si cae en varias, vale **la más chica**.
- Con `price` se cobra ese monto (0 es gratis). Con `price: null` se cobra por los escalones
  (`DeliveryTier`), y más allá del último está fuera de zona.
- `deliveryFreeFrom` vale en los dos casos.
- Fuera de todas: `400 OUT_OF_DELIVERY_RANGE` con `suggest: "PICKUP"`, el mismo código de siempre.
- **El pedido de la tienda se corta**; el del mostrador y la revisión siguen, sin precio de envío y con
  `deliveryWarning`. Antes el mostrador también se cortaba si mandaba coordenadas fuera de rango.
- El pedido guarda `deliveryZoneName` y `deliveryFee`. Cambiar o borrar la zona no toca los tomados.
- Prendido, la tienda exige coordenadas (`DELIVERY_COORDS_REQUIRED`).
- Borrar la última zona apaga `deliveryZonesEnabled`. Pausarlas todas no: es no repartir hoy.

## Rutas

Leer: `configuracion`, `despacho` u `ordenes`. Escribir: `configuracion`.

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/delivery/zones` | Lista `{ id, name, polygon, price, isActive }` |
| POST | `/delivery/zones` | `{ name, polygon, price, isActive? }` → 201 `{ zone }` |
| PATCH | `/delivery/zones/:zoneId` | Cualquiera de esos campos → `{ zone }` |
| DELETE | `/delivery/zones/:zoneId` | `{ deliveryZonesEnabled }`, por si era la última |
| PATCH | `/tenant-config/:tenantId` | `{ deliveryZonesEnabled }` |

`polygon` es un `Polygon` de GeoJSON con un solo anillo cerrado, puntos `[lng, lat]`: de 3 a 2000
esquinas, sin bordes que se crucen. Estas rutas aceptan 100 KB; el resto de la API, 10 KB.

`POST /store/delivery/quote` y `POST /delivery/quote` suman `zone: { id, name } | null` y
`pricing: "ZONE"`. `GET /store/config` suma `deliveryZonesEnabled`.

## Errores propios

- `DELIVERY_ZONES_REQUIRED` (409): prender sin ninguna zona.
- `DELIVERY_ZONE_NEEDS_TIERS` (409): cobrar por distancia sin origen o sin escalones.
- `DELIVERY_TIERS_IN_USE` (409): vaciar los escalones con una zona que cobra por distancia.
- `DELIVERY_ZONE_NOT_FOUND` (404).
