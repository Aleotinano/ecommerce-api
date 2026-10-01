---
lado: contrato
---

# Migración del panel de Caja (2026-09-04 / 05)

Qué tocar en el front, en orden, para ponerse al día con los dos cambios de backend. La referencia
completa del módulo sigue siendo [FRONTEND_CASH_REGISTER.md](FRONTEND_CASH_REGISTER.md); esto es el
**changelog accionable**.

Todos los payloads de acá son respuestas reales del backend, capturadas contra el server.

---

## Por qué cambió

La caja tenía features que ningún local usaba: turnos con horario que abrían y cerraban la caja
solos, un arqueo del saldo bancario que nadie contaba, y un cierre que volvía a abrir la caja en el
acto. Se sacaron. La caja ahora es **100 % manual**: una persona la abre, una persona la cierra.

Después, al usarla, aparecieron dos huecos que se taparon el 05: el turno no tenía nombre (se
rotulaba con el `id`) y no había forma de ver cuánto se movió en total.

---

## 1. Lo que se rompe (hay que tocarlo sí o sí)

| Antes | Ahora |
|---|---|
| `POST /open` aceptaba `openingTransferAmount` | ya no existe |
| `POST /close` aceptaba `countedTransferAmount` | ya no: **no se cuenta el banco** |
| `POST /close` aceptaba `reopen` | ya no: cerrar **siempre** deja la caja cerrada |
| la respuesta de `close` traía `nextSession` | ya no |
| `GET /current` traía `vencido` / `vencidoHaceMinutos` | **`abiertaHaceHoras`** / **`olvidada`** |
| `totals` traía `expectedTransferAmount`, `countedTransferAmount`, `transferDifference` | solo `transferTotal` (informativo) |
| el turno traía `label`, `expiresAt`, `trigger`, `closedWithoutCount` | ya no |
| `PATCH /tenant-config/:id` aceptaba `cashSchedule` | ya no (lo reemplaza `cashShiftStarts`, §4) |
| cobrar sin caja abierta **la abría sola** | **409 `CASH_SESSION_NOT_OPEN`** |

## 2. Lo que se agrega (aditivo, no rompe nada)

| Novedad | Dónde |
|---|---|
| El turno se llama matutino / vespertino / nocturno | `session.shift`, y `shift?` en `POST /open` |
| Qué turno preseleccionar al abrir | `shiftSugerido` en `GET /current` |
| Cuánto se movió, por vía y en total | `totals.cashNet`, `totals.transferTotal`, `totals.movedTotal` |
| A qué hora arranca cada turno | `cashShiftStarts` en la config del tenant |
| Aviso de caja que quedó abierta | `session.olvidada` + `session.abiertaHaceHoras` |

---

## 3. Los payloads

### `GET /cash-register/current` — sin caja abierta

```json
{ "session": null, "shiftSugerido": "NIGHT" }
```

**No es un error.** Es el estado normal antes de que alguien abra: pintá el formulario de apertura
con el turno de `shiftSugerido` ya marcado.

### `GET /cash-register/current` — con caja abierta

```jsonc
{
  "session": {
    "id": 7,
    "status": "OPEN",
    "shift": "NIGHT",              // ← nuevo
    "openingAmount": 2000,
    "openedById": 1,
    "openedAt": "2026-09-05T06:02:13.653Z",
    "openingNote": null,

    // Columnas de cierre: NULL mientras el turno está abierto. Ver el aviso de abajo.
    "closedById": null, "closedAt": null, "closingNote": null,
    "countedCashAmount": null, "expectedCashAmount": null, "cashDifference": null,
    "transferTotal": null, "withdrawnCashAmount": null, "pettyCashAmount": null,

    "abiertaHaceHoras": 0,         // ← nuevo
    "olvidada": false,             // ← nuevo (true a partir de 16 h)

    "movements": [ /* ... */ ],
    "orders": [ /* las que archivó este turno */ ],
    "ordersToClose": { "toArchive": 0, "staysOpen": 2, "unpaid": 0 },

    "totals": {
      "cashNet": 3500,             // ← nuevo: movido en efectivo, SIN la apertura
      "transferTotal": 9000,       //          movido por transferencia
      "movedTotal": 12500,         // ← nuevo: la suma de los dos
      "expectedCashAmount": 5500,  //          apertura (2000) + cashNet (3500)
      "countedCashAmount": null,   //          todavía nadie contó
      "cashDifference": null,
      "expectedNegative": false
    }
  },
  "shiftSugerido": "NIGHT"
}
```

> [!warning] Leé los montos de `totals`, no de la fila
> `session.expectedCashAmount` viene **`null`** con el turno abierto: es una columna que se escribe
> al cerrar. El número en vivo está en `session.totals.expectedCashAmount`. Con el turno cerrado
> coinciden, así que si leés **siempre** de `totals` no tenés que acordarte de la diferencia.

### `POST /cash-register/open`

```jsonc
// Los tres campos son opcionales.
{ "openingAmount": 2000,   // sin esto: lo que quedó en el cajón al cerrar el turno anterior
  "shift": "AFTERNOON",    // sin esto: el turno que corresponde a la hora
  "note": null }
```
→ `201 { "message": "Caja abierta", "session": { ... } }`

### `POST /cash-register/close`

```jsonc
{ "countedCashAmount": 5400,     // obligatorio: lo que la persona contó
  "withdrawnCashAmount": 4000,   // opcional: lo que se lleva (la "caja grande")
  "note": "faltan 100" }
```

```jsonc
{
  "message": "Caja cerrada",
  "session": {
    "id": 7, "status": "CLOSED", "shift": "NIGHT",
    "openingAmount": 2000,
    "countedCashAmount": 5400,
    "expectedCashAmount": 5500,
    "cashDifference": -100,        // negativo = falta plata
    "transferTotal": 9000,
    "withdrawnCashAmount": 4000,
    "pettyCashAmount": 1400,       // lo que queda: arranque propuesto del turno siguiente
    "totals": { "cashNet": 3500, "transferTotal": 9000, "movedTotal": 12500,
                "expectedCashAmount": 5500, "countedCashAmount": 5400,
                "cashDifference": -100, "expectedNegative": false },
    "summary": { "byType": {}, "byCategory": {}, "count": 2 },
    "archivedOrders": 0            // órdenes que este cierre sacó del tablero
  }
}
```

**No hay `nextSession`.** Después del cierre no queda caja abierta: mandá al usuario a la vista de
apertura. `summary` trae **solo los ejes** (`byType`, `byCategory`, `count`) — los netos están en
`totals`, en un solo lugar.

---

## 4. La config del tenant

Se fue `cashSchedule` (franjas `from`/`to` que abrían y cerraban la caja). Lo reemplaza
`cashShiftStarts`, que es **solo el horario que decide qué turno se sugiere**:

```json
{ "cashShiftStarts": { "morning": "06:00", "afternoon": "13:00", "night": "20:00" } }
```

Tres horas de **arranque**, no rangos: el día se parte en tres solo, sin huecos ni solapes. `null` =
esos mismos defaults. Los tres son obligatorios si mandás el objeto, formato `HH:MM` en 24 h, y no
pueden ser dos iguales (400, con el mensaje en `errors.cashShiftStarts`).

Si el panel tenía un formulario de turnos con horas de inicio y fin, ahora son tres horas sueltas.

---

## 5. Checklist por pantalla

### Pantalla de Caja — sin turno abierto
- [ ] Tratar `session: null` como estado normal, con el botón "Abrir caja" (no un error).
- [ ] Formulario de apertura: monto (precargado con lo que quedó del cierre anterior si el back lo
      manda) + **tres botones de turno** con `shiftSugerido` marcado.
- [ ] Sacar cualquier campo de saldo de transferencias de la apertura.

### Pantalla de Caja — turno abierto
- [ ] Titular con `session.shift` ("Turno vespertino"), no con el `id`.
- [ ] **Dos bloques separados**: "Movido en el turno" (`cashNet` / `transferTotal` / `movedTotal`) y
      "Arqueo del cajón" (`expectedCashAmount` → contado → diferencia). No sumarlos: `movedTotal` no
      incluye el fondo de apertura y `expectedCashAmount` sí.
- [ ] Banner cuando `olvidada === true`, con `abiertaHaceHoras` y el botón de cerrar al lado. **No
      cerrar automáticamente**: cerrar es declarar un conteo y lo hace una persona.
- [ ] Sacar el badge de "vencido" (`vencido` / `vencidoHaceMinutos` ya no existen).

### Formulario de cierre
- [ ] Sacar el campo de conteo del banco (`countedTransferAmount`).
- [ ] Sacar el switch de `reopen`.
- [ ] Dejar `countedCashAmount` (obligatorio) y `withdrawnCashAmount` (opcional), validando que el
      retiro no supere lo contado — si no, 409 `CASH_WITHDRAWAL_EXCEEDS_COUNT`.
- [ ] Después de cerrar, redirigir a la vista de apertura.

### Historial y detalle de turno
- [ ] Mostrar el nombre del turno; `shift: null` en los turnos anteriores al 2026-09-05 → caé a la
      fecha y hora de apertura.
- [ ] Sacar las columnas de arqueo de transferencias.
- [ ] Sacar la marca de "cerrado sin conteo" (`closedWithoutCount` ya no existe).

### Órdenes
- [ ] **El más importante.** Manejar `409 CASH_SESSION_NOT_OPEN` al confirmar un cobro o completar
      una orden en efectivo: antes el backend abría la caja solo, ahora no. Es el caso normal de la
      mañana, así que va con un CTA "Abrir caja", no con un toast rojo.

### Config del tenant
- [ ] Reemplazar el formulario de `cashSchedule` por tres horas (`cashShiftStarts`), o sacarlo si no
      lo vas a exponer: `null` usa los defaults y todo funciona igual.

### Dashboard
- [ ] Sacar `turnosSinArqueo` del panel de caja (ya no existe: no hay cierres sin conteo).
