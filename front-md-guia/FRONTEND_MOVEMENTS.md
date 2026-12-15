---
lado: contrato
---

# Guía frontend: Movimientos (transferencias de Mercado Pago)

Feature: **bandeja de transferencias**. Las transferencias que los clientes hacen al alias de Mercado
Pago del negocio aparecen solas en el panel. La persona elige de qué orden es cada una y con eso la
orden queda cobrada. Ya no hace falta abrir la app del banco para confirmar una transferencia.

> Es **exclusivo del Panel Admin**: rutas `/movements` y `/tenant-config`, cookie. Ver
> [FRONTEND_INTEGRATION.md](FRONTEND_INTEGRATION.md). Requiere el permiso **`ordenes`**, el mismo que
> los botones de confirmar cobro.

## 1. Conectar la cuenta (Configuración)

La misma cuenta sirve para la bandeja y para cobrar online en la tienda.

### Botón "Conectar Mercado Pago" (OAuth, la forma principal)

1. `POST /mercadopago/oauth/connect` (cookie, permiso `configuracion`) → `{ url }`.
2. `window.location.href = url`. El comercio inicia sesión en Mercado Pago y autoriza.
3. Mercado Pago vuelve al backend, y el backend redirige a **`/dashboard/config`** con:
   - `?mercadopago=connected`: listo; volver a pedir la config.
   - `?mercadopago=error&code=...`: mostrar el mensaje y dejar reintentar.

| `code` en la vuelta | Qué decirle al usuario |
|---|---|
| `ACCESS_DENIED` | Cancelaste en Mercado Pago |
| `MERCADOPAGO_OAUTH_STATE_INVALID` | El link venció (dura 10 min). Volvé a apretar el botón |
| `MERCADOPAGO_OAUTH_REJECTED` | Mercado Pago no aceptó la conexión. Reintentá |
| `MERCADOPAGO_UNREACHABLE` | Mercado Pago no respondió. Reintentá en un rato |

- `POST /mercadopago/oauth/connect` responde `503 MERCADOPAGO_OAUTH_NOT_CONFIGURED` si el servidor
  no tiene la app de la plataforma: ahí mostrar solo el campo para pegar el token (abajo).
- En la demo responde `403 DEMO_READ_ONLY`.
- Conectada por OAuth, la config trae **`mercadoPagoTokenExpiresAt`**: el backend lo renueva solo un
  mes antes. Si está a menos de 7 días, algo falló: mostrar "Volvé a conectar Mercado Pago".

### Qué cuenta quedó conectada

`GET /mercadopago/account` (cookie, permiso `configuracion`) →
`{ userId, nickname, email, usedByOtherStore }`. Mercado Pago autoriza la cuenta abierta en el
navegador, a veces sin preguntar, así que hay que mostrarla. `nickname` y `email` vienen en `null` si
MP no responde: mostrar `userId`. Con `usedByOtherStore: true`, avisar que otra tienda cobra en la
misma cuenta; no es un error. Sin cuenta conectada es `409 MERCADOPAGO_ACCOUNT_NOT_CONNECTED`.

### Pegar el Access Token (alternativa)

`PATCH /tenant-config/:tenantId` con `{ "mercadoPagoAccessToken": "APP_USR-..." }`.

- Es el **Access Token de producción** de la cuenta de MP **que recibe las transferencias**. No es la
  Public Key, aunque también empiece con `APP_USR-`.
- El backend lo valida contra MP antes de guardar. Errores para mostrar al lado del campo:

| `error.code` | Qué decirle al usuario |
|---|---|
| `MERCADOPAGO_TEST_ACCOUNT` | Es un usuario de **prueba**. Entrá al panel de developers con la cuenta real |
| `MERCADOPAGO_TOKEN_INVALID` | MP lo rechazó. Revisá que sea el Access Token y no la Public Key |
| `MERCADOPAGO_UNREACHABLE` (502) | MP no respondió. Reintentá |
| 400 de validación | No empieza con `APP_USR-` |

- El token **nunca vuelve** en el GET. Lo que vuelve es **`mercadoPagoUserId`**: si no es null, la cuenta
  está conectada. Mostrá "Cuenta conectada" y un botón "Desconectar".
- Desconectar: `{ "mercadoPagoAccessToken": null }`. También apaga el cobro online.

### Cobrar online

`PATCH /tenant-config/:tenantId` con `{ "mercadoPagoCheckoutEnabled": true | false }`. Nace apagado:
conectar la cuenta no alcanza para que la tienda ofrezca Mercado Pago. El valor vuelve en el GET.
Prenderlo sin cuenta es `409 MERCADOPAGO_ACCOUNT_NOT_CONNECTED`. Apagarlo no afecta a los pedidos que ya
eligieron Mercado Pago: se pueden seguir pagando.

## 2. La bandeja

`GET /movements?status=UNMATCHED&limit=20&offset=0`. También acepta `from` y `to` (fechas ISO).

```json
{
  "items": [
    {
      "id": 12,
      "externalId": "180783372467",
      "amount": 18500,
      "receivedAt": "2026-10-01T13:30:41.000Z",
      "payerName": "Juan Pérez",
      "payerDocument": "20301112223",
      "description": null,
      "status": "UNMATCHED",
      "orderId": null,
      "order": null,
      "linkedAt": null,
      "ignoreNote": null
    }
  ],
  "total": 1, "limit": 20, "offset": 0
}
```

- `payerName` puede venir **null**: MP no siempre dice quién transfirió. Mostrá monto y hora, que es lo
  que siempre está.
- Las transferencias entran solas cada ~2 minutos. El botón **"Actualizar"** llama a
  `POST /movements/sync` → `{ fetched, matched, created }`. Si `created > 0`, recargá la lista.
  - `409 MERCADOPAGO_ACCOUNT_NOT_CONNECTED`: no hay cuenta conectada. Llevá al usuario a Configuración.
  - `409 MERCADOPAGO_TOKEN_INVALID`: el token dejó de servir, hay que volver a cargarlo.
  - `429`: lo apretaron demasiado. Esperar `retryAfter`.
- Pestañas sugeridas: **Por asignar** (`UNMATCHED`), **Asignadas** (`LINKED`, con `order.id` y
  `order.contactName`), **Ignoradas** (`IGNORED`).

## 3. Asignar una transferencia a una orden

`GET /movements/:id` devuelve el movimiento más `candidates`, ordenadas de más a menos probable:

```json
"candidates": [
  {
    "reasons": ["AMOUNT_EXACT", "NAME"],
    "pending": 18500,
    "order": { "id": 341, "contactName": "Juan", "total": 18500, "status": "NEW",
               "paymentStatus": "PENDING", "paymentMethod": "TRANSFER", "createdAt": "..." }
  }
]
```

- `reasons` explica por qué se sugiere: `AMOUNT_EXACT` (coincide el monto) y `NAME` (coincide el nombre).
  Mostralo como chips.
- Puede venir vacío. Dejá también un buscador de orden por número para elegirla a mano.
- **Asignar:** `POST /movements/:id/link` `{ "orderId": 341 }` devuelve `{ message, order }` con la orden
  ya actualizada (`paymentStatus`, etc.).

| `error.code` | Caso | UI |
|---|---|---|
| `MOVEMENT_EXCEEDS_PENDING` | La orden debe menos que la transferencia, o ya estaba cobrada (`details.pending`, `details.amount`) | "Esa orden ya está cobrada" o "debe $X". Elegí otra |
| `MOVEMENT_NOT_LINKABLE` | Otra persona la asignó recién, o está ignorada | Recargar la bandeja |
| `CASH_SESSION_NOT_OPEN` | Caja habilitada y cerrada | Botón "Abrir caja", igual que en cualquier cobro |
| `ORDER_ALREADY_CANCELLED` | | Elegí otra orden |

- Pedí **confirmación** antes de asignar ("¿Asignar $18.500 a la orden #341?"): **no hay deshacer**.

## 4. Ignorar

Para lo que no es una venta, como una transferencia personal o un reintegro:
- `POST /movements/:id/ignore` con `{ "note": "opcional" }`.
- `POST /movements/:id/restore` la devuelve a "Por asignar".
- `409 MOVEMENT_WRONG_STATUS` si el estado ya cambió.

## 5. En el detalle de la orden

Cada fila de `GET /orders/:id/payments` trae `movement`:
`{ id, externalId, receivedAt, payerName }` o `null`. Si viene, mostrá "Transferencia Mercado Pago ·
1/10 10:30": es plata que **se vio entrar**, a diferencia de un cobro confirmado a mano.
