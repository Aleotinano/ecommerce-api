# Semáforo de tiempo del tablero de órdenes

El backend ya entrega las dos piezas que le faltaban al semáforo de las cards: **los umbrales**
(`orderSlaTargets`, en la config del tenant) y **desde cuándo medir** (`statusChangedAt`, en cada
fila del listado). El cálculo y el badge ya estaban del lado del panel.

---

## 1. `statusChangedAt` — el reloj

`GET /orders/all` ahora devuelve, en **cada fila**, un campo más:

```jsonc
{
  "id": 482,
  "status": "PROCESSING",
  "createdAt":       "2026-08-24T09:12:00.000Z",  // cuándo ENTRÓ el pedido
  "updatedAt":       "2026-08-24T14:31:07.000Z",  // cualquier edición
  "statusChangedAt": "2026-08-24T14:28:41.000Z"   // ← medí contra esto
}
```

Es la fecha de la **última transición de estado**: desde cuándo la orden está donde está.

**Sacá el fallback a `createdAt` de `sla.ts`.** Era pesimista para todo lo que no fuera `NEW`: con
`createdAt`, una orden que entró a las 9 de la mañana se pintaba roja apenas alguien la movía a
"Preparando" a las 14:28, cuando en realidad recién había empezado a prepararse.

Y no uses `updatedAt` como sustituto: lo corre **cualquier** edición administrativa —confirmar una
transferencia, adjuntar un comprobante—, así que un trámite de dinero le resetea el reloj de
producción a una orden que hace rato que espera.

Notas:

- Viene en **todas** las filas, siempre con valor. En una orden recién creada es igual a
  `createdAt`.
- Es solo del **listado**. El detalle (`GET /orders/:id`) sigue trayendo el `timeline` completo,
  que es de donde saldría el mismo dato si lo necesitás ahí.
- Los tipos de `@repo/shared` ya lo tenían declarado opcional, así que no hay nada que migrar: pasa
  a estar siempre presente.

---

## 2. `orderSlaTargets` — los umbrales

Un campo más de la config del tenant. Sale en `GET /tenant-config/:tenantId` (y en
`GET /store/config`, aunque al storefront no le sirve):

```json
{
  "orderSlaTargets": {
    "NEW":        { "warn": 5,  "late": 10 },
    "PROCESSING": { "warn": 20, "late": 35 },
    "READY":      { "warn": 10, "late": 20 }
  }
}
```

Minutos enteros. `warn` = a partir de ahí la card va naranja; `late` = a partir de ahí, roja.

### Reglas que el formulario tiene que respetar

| regla | qué pasa si no |
|---|---|
| el mapa es **parcial**: mandá solo los estados configurados | — |
| `null` o `{}` = **sin semáforo**, tablero neutro | — |
| un estado **ausente** del mapa **no se pinta** | — |
| `warn < late`, ambos enteros positivos | `400`, mensaje en `errors.orderSlaTargets` |
| las claves son códigos de `GET /order-statuses` | `400` diciendo cuál no existe |
| dentro del umbral solo van `warn` y `late` | `400` |

El default es **no pintar nada**. Un tenant que nunca tocó esto tiene `orderSlaTargets: null` y su
tablero sale neutro — el semáforo se prende donde el tenant lo pidió, no en todo el tablero.

### Cómo se guarda

Por el **PATCH de configuración de siempre**, no por un endpoint propio:

```http
PATCH /tenant-config/:tenantId
Content-Type: application/json

{ "orderSlaTargets": { "PROCESSING": { "warn": 20, "late": 35 } } }
```

```json
{ "message": "Configuración actualizada", "config": { "...": "...", "orderSlaTargets": { } } }
```

- **Rol: `ADMIN`**, igual que el resto del PATCH de config. STAFF no lo edita.
- Es un PATCH parcial de config: mandar `orderSlaTargets` **no** toca ningún otro campo.
- Mandar el mapa **completo** cada vez que se guarda: el campo se reemplaza entero, no se mergea
  por estado. Para borrar el umbral de un solo estado, reenviá el mapa sin esa clave.
- Para apagar el semáforo del tenant entero, mandá `orderSlaTargets: null`.
- **El cambio se ve al instante**: la escritura invalida la cache de config. No hay que esperar
  ningún TTL (era la confusión conocida con `cashRegisterEnabled`).

### Para armar el formulario

Los estados que se pueden configurar salen de `GET /order-statuses` — la misma llamada que ya usás
para el pipeline del tablero, sin auth y cacheable. Los que tienen sentido en un semáforo son los
del pipeline con `position != null` y antes de la entrega (`NEW`, `PROCESSING`, `READY`); el backend
acepta también `COMPLETED` y `CANCELLED`, pero un umbral en un estado terminal no mide nada útil.
