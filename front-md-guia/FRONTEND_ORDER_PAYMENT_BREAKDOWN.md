---
lado: contrato
---

# Guía frontend: el bloque de cobro de la card

Feature: la card de orden ya puede mostrar **cuánto falta cobrar por cada vía**, con su botón de
confirmar por método, y **el vuelto** que hay que prepararle al cliente.

```
Falta cobrar                                    $28.300 de $28.300
┌────────────────────────────────────────────────────────────────┐
│ Transferencia                    $18.000                       │
│ [Adjuntar comprobante]  [Confirmar]                            │
├────────────────────────────────────────────────────────────────┤
│ Efectivo                         $10.300                       │
│   Abona con $20.000                             vuelto $9.700  │
│ [Confirmar]                                                    │
└────────────────────────────────────────────────────────────────┘
```

> Es del **Panel Admin** (rutas `/orders/...`, cookie — ver
> [FRONTEND_INTEGRATION.md](FRONTEND_INTEGRATION.md)). El único pedazo que toca el storefront es
> el campo `cashChangeFor` del checkout (§4).

**Todo el bloque sale del `payment` que ya viene en cada orden del tablero.** No hay una llamada
por card: `GET /orders/all` trae el desglose completo de todas las órdenes de la página.

---

## 1. El objeto `payment`

Viene en las respuestas del panel — tablero (`GET /orders/all`), detalle (`GET /orders/:id`) y en
la respuesta de cada acción de cobro — al lado de `blockers` y `canProduce`:

```json
{
  "payment": {
    "total":    28300,
    "paid":     0,
    "charged":  0,
    "refunded": 0,
    "pending":  28300,
    "settled":  false,

    "expected":         { "CASH": 10300, "TRANSFER": 18000 },
    "byChannel":        { "CASH": 0, "TRANSFER": 0, "GATEWAY": 0 },
    "pendingByChannel": { "CASH": 10300, "TRANSFER": 18000 },

    "cash": { "changeFor": 20000, "change": 9700 },

    "entries":   0,
    "estimated": false
  }
}
```

| Campo | Qué es | En la card |
|---|---|---|
| `total` / `pending` | el total y lo que falta | "Falta cobrar **$28.300** de **$28.300**" |
| `pendingByChannel` | lo que falta **por vía** | una fila por cada vía con valor `> 0` |
| `byChannel` | lo que ya entró por vía | el detalle del estado cobrado: "Transf. $18.000 · Efectivo $10.300" |
| `expected` | lo pactado por vía | rara vez se pinta: sirve para "cobrado $4.000 de $10.300" |
| `settled` | ¿está saldada? | pinta el bloque verde "✓ Cobrado" |
| `cash.changeFor` | con cuánto abona el cliente | "Abona con $20.000" |
| `cash.change` | vuelto a preparar | "vuelto $9.700" |
| `refunded` | devoluciones | mostralo si es `> 0`: `paid` viene neteado |

**Cómo se arma el bloque, en una regla:** una fila por cada vía de `pendingByChannel` con valor
`> 0`. Si no queda ninguna, la orden está cobrada — pintá el bloque verde con `byChannel`.

Dos detalles que evitan bugs:

- **`cash` viene siempre, con `null` adentro cuando no aplica** (`{ "changeFor": null, "change": null }`).
  No chequees si la clave existe; chequeá si `changeFor` es null.
- **`cash.change` se recalcula contra lo que FALTA**, no contra lo pactado. Si ya se cobró parte del
  efectivo, el vuelto baja solo; cuando el efectivo queda saldado, `change` vuelve a valer lo mismo
  que `changeFor` (no falta nada, no hay nada que cambiar). No lo calcules vos.

`estimated: true` significa que la orden vino sin el libro de cobros cargado y los números son una
estimación desde los sellos. En las rutas del panel no pasa; si lo ves, no muestres montos exactos.

---

## 2. Confirmar UNA vía

```
POST /orders/:id/confirm-payment      { "channel": "CASH" }
```

En una orden **MIXED**, `channel` cobra **solo esa vía** y deja la otra esperando: es exactamente el
botón "Confirmar" que está abajo de cada método. El monto lo decide el backend (lo que falte por esa
vía) — **no lo mandes**.

- Confirmar el efectivo de una MIXED → se anota $10.300, la orden **no** queda sellada, y
  `pendingByChannel` pasa a `{ CASH: 0, TRANSFER: 18000 }`.
- Confirmar después la transferencia → `settled: true` y `paymentStatus: "PAID_IN_FULL"`.
- **Sin** `channel` sobre una MIXED → cobra las dos vías de una (el botón "Cobrar todo").
- Volver a confirmar una vía ya saldada no hace nada y responde 200: el botón es idempotente.

En órdenes que no son MIXED, `channel` sigue siendo lo que era: la vía por la que entró la plata,
obligatoria solo cuando la orden todavía no tiene método de pago definido (las del bot) — si falta,
sale `PAYMENT_CHANNEL_REQUIRED`.

Para la transferencia conviene el endpoint dedicado, porque además enlaza el comprobante que se
miró (ver [FRONTEND_TRANSFER_RECEIPTS.md](FRONTEND_TRANSFER_RECEIPTS.md)):

```
POST /orders/:id/confirm-transfer     { "receiptIds": [12] }
```

### `paymentStatus` con un cobro parcial

Cobrada una sola vía, `paymentStatus` queda en **`DEPOSIT_PAID`**. Ese es el nombre que el enum le da
a "entró plata pero no toda" — no significa que haya una seña. Para saber si la orden está cobrada
usá **`payment.settled`**, no el enum.

---

## 3. El estado "cobrado"

Cuando `settled` es `true` el bloque se achica a una línea:

```
✓ Cobrado                                        $28.300
Transf. $18.000 · Efectivo $10.300        [Ver comprobante]
```

Los montos salen de `byChannel` (mostrá solo las vías con valor `> 0`) y el link del comprobante,
de `receiptsCount > 0` en el tablero (las filas con su URL firmada salen por
`GET /orders/:id/receipts`).

---

## 4. `cashChangeFor` en el checkout

El "abona con" lo carga **el cliente al comprar**, no el cajero. Es un campo opcional de
`POST /store/orders` (y de la carga de mostrador, `POST /orders`):

```json
{
  "fulfillmentMethod": "DELIVERY",
  "paymentMethod": "MIXED",
  "cashAmount": 10300,
  "transferAmount": 18000,
  "cashChangeFor": 20000
}
```

Mostralo solo si el método elegido incluye efectivo (`CASH` o `MIXED`), con un texto tipo *"¿con
cuánto abonás? (para llevarte el vuelto)"*. Reglas:

| Situación | Respuesta |
|---|---|
| `paymentMethod: "TRANSFER"` + `cashChangeFor` | 400 de validación: no hay efectivo que devolver |
| `cashChangeFor` menor a lo que se paga en efectivo | 400 `CASH_CHANGE_TOO_LOW`, con `details: { esperado, abonaCon }` |
| `cashChangeFor` igual a lo que se paga | válido — paga justo, vuelto $0 |
| sin el campo | válido, es el caso normal |

El `CASH_CHANGE_TOO_LOW` trae los dos números para que el formulario diga *"con $5.000 no alcanza:
en efectivo van $10.300"* en vez de un error genérico.

El dato queda **congelado en la orden**: no se recalcula ni se corrige desde el panel. Si el cliente
cambia de idea, el cajero cobra y listo — el vuelto es una ayuda para preparar el cambio, no un
registro contable.
