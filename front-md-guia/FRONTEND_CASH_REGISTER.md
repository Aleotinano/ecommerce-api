---
lado: contrato
---

# Guía frontend: Caja (turno, movimientos, arqueo)

Feature: **caja registradora** — el turno de caja física del local. Con cuánto efectivo se abre, qué
entró y qué salió, con cuánto se cierra, y **cuánta diferencia** hubo entre lo esperado y lo contado.

Además del cobro de las órdenes (que **cae solo**, ver §6), es el libro de la plata del negocio: los
sueldos, los insumos, los retiros y los aportes de cambio se cargan a mano con una **etiqueta** y un
destinatario opcional. Eso es lo que hace que se pueda contestar *"cuánto pagué de sueldos en julio"*.

> Es **exclusivo del Panel Admin** (rutas `/cash-register`, sin prefijo, cookie — ver
> [FRONTEND_INTEGRATION.md](FRONTEND_INTEGRATION.md)). El storefront no lo toca ni lo ve.
>
> La caja **no es un día calendario**: es un turno explícito. No hay "caja del 29/07", hay "el turno
> que abrió Fulano a las 9:05 y cerró a las 21:30".

> [!warning] Cambió el contrato (2026-09-04) — la caja se simplificó
> La caja ahora es **100% manual**: la abre una persona y la cierra una persona. Se fueron los turnos
> con horario, la apertura/cierre automáticos y el arqueo del saldo de transferencias, y **cerrar
> deja la caja cerrada** (ya no reabre sola).
>
> | Antes | Ahora |
> |---|---|
> | `POST /open` aceptaba `openingTransferAmount` | ya no |
> | `POST /close` aceptaba `countedTransferAmount` y `reopen` | ya no |
> | la respuesta de `close` traía `nextSession` | ya no: la caja queda cerrada |
> | `GET /current` traía `vencido` y `vencidoHaceMinutos` | **`abiertaHaceHoras`** y **`olvidada`** |
> | `totals` traía `expectedTransferAmount`, `countedTransferAmount`, `transferDifference` | solo `transferTotal` |
> | el turno traía `label`, `expiresAt`, `trigger`, `closedWithoutCount` | ya no |
> | `PATCH /tenant-config/:id` aceptaba `cashSchedule` | ya no |
> | cobrar sin caja abierta la abría sola | **409 `CASH_SESSION_NOT_OPEN`** — hay que abrirla |
>
> Lo último es lo que más se nota en la UI: ese 409 ahora es un caso **normal** de la mañana, no una
> falla. Pintalo con un botón "Abrir caja", no con un toast de error rojo.
>
> **Para migrar el panel hay un checklist por pantalla, con los payloads reales, en
> [FRONTEND_CASH_REGISTER_MIGRACION.md](FRONTEND_CASH_REGISTER_MIGRACION.md).**

> [!warning] Y esto se agregó el 2026-09-05 (aditivo, no rompe nada)
> | Novedad | Dónde |
> |---|---|
> | El turno se llama **matutino / vespertino / nocturno** | `session.shift`, y `shift?` en `POST /open` (§5.2) |
> | Qué turno dejar preseleccionado al abrir | `shiftSugerido`, en la respuesta de `GET /current` |
> | Cuánto se movió, por vía y **en total** | `totals.cashNet`, `totals.transferTotal`, `totals.movedTotal` (§1.1) |
> | A qué hora arranca cada turno | `cashShiftStarts` en la config del tenant (§5.2) |

---

## 0. Antes que nada: el módulo es opt-in

`TenantConfig.cashRegisterEnabled` (booleano, viene en `GET /tenant-config/:tenantId` y en
`GET /store/config`). **Si es `false`, todos los endpoints devuelven `404 CASH_REGISTER_DISABLED`** —
no mostrar la sección del panel.

No es editable desde el panel (está en los campos de solo lectura, como `depositEnabled`): lo
habilitamos nosotros por tenant. Si el cliente lo pide, es un pedido a nosotros, no un toggle.

---

## 1. Modelo

| Entidad | Campo | Tipo | Notas |
|---|---|---|---|
| `session` | `id`, `status` | `"OPEN" \| "CLOSED"` | Hay **a lo sumo un turno OPEN** por tenant (varios por día es normal: mañana/tarde/noche) |
| | `shift` | `"MORNING" \| "AFTERNOON" \| "NIGHT"` \| null | cuál de los tres turnos es. `null` solo en los turnos anteriores al 2026-09-05 |
| | `abiertaHaceHoras`, `olvidada` | number, boolean | **solo en `/current`**: hace cuánto está abierta y si pasó las 16 h sin que nadie la cierre. Derivados, no columnas |
| | `openingAmount` | number ≥ 0 | efectivo declarado al abrir (0 es válido). Sin monto en el body, arranca con lo que quedó del cierre anterior |
| | `openedById`, `openedAt`, `openingNote` | — | quién y cuándo abrió |
| | `closedById`, `closedAt`, `closingNote` | `null` mientras está abierto | |
| | `countedCashAmount` | number \| null | lo que la persona contó a mano |
| | `expectedCashAmount` | number \| null | `openingAmount + Σ movimientos en efectivo`. **`null` con el turno abierto** — el vivo está en `totals` (§1.1) |
| | `cashDifference` | number \| null | `contado − esperado`. **Negativo = falta plata** |
| | `withdrawnCashAmount`, `pettyCashAmount` | number \| null | del cierre: lo que se retiró y lo que quedó en el cajón. `null` mientras el turno está abierto |
| | `transferTotal` | number \| null | neto movido por transferencia. **Informativo, NO se cuenta ni se arquea**. También `null` con el turno abierto |
| | `totals` | objeto | **el que hay que leer**: el arqueo y lo movido, siempre calculados. Ver §1.1 |
| | `movements` | array | los movimientos del turno, con su `category` y su `order` resueltos. En `/current` vienen **del más nuevo al más viejo**; en `/cash-register/:id`, cronológicos |
| | `orders` | array | las órdenes que **este turno archivó** al cerrar (vacío mientras está abierto) |
| | `ordersToClose` | `{ toArchive, staysOpen, unpaid }` | qué se va a llevar el cierre. Mostralo **antes** de firmar. `null` en un turno ya cerrado |
| `movement` | `type` | enum | `INCOME` \| `EXPENSE` (manuales) · `ORDER_DEPOSIT` \| `ORDER_PAYMENT` \| `ORDER_REFUND` (automáticos) |
| | `channel` | `"CASH" \| "TRANSFER"` | `GATEWAY` (MercadoPago) **no existe** acá |
| | `amount` | number > 0 | **siempre positivo**; el signo lo da el `type` (ver abajo) |
| | `categoryId` + `category` | int | la etiqueta, **siempre poblada, también en los `ORDER_*`**: esos llevan la reservada (`venta` / `devolucion`), asignada por el backend. El chip sale de `category.label` sin traducir nada |
| | `payee` | string \| null | a quién se le pagó ("Juan", "Panadería López") |
| | `orderId` | int \| null | presente solo en los `ORDER_*`. **Sin FK**: la orden pudo borrarse |
| | `order` | `{ id, contactName, origin, user }` \| null | resuelto por el backend, no hay que pedir la orden aparte. `null` con `orderId` presente = la orden ya no existe: mostrá `Orden #{orderId}` a secas |
| | `createdByName` | string \| null | username de quien cargó el movimiento (resuelto, no hace falta pedir el usuario) |
| | `note`, `createdById`, `createdAt` | — | |
| `category` | `id`, `key`, `label` | — | `key` es el slug estable y **no se puede editar**; `label` sí |
| | `isSystem` | boolean | etiqueta **reservada** (`venta`, `devolucion`): la usan los cobros de órdenes. **No la ofrezcas en el picker**, no se borra ni se desactiva — solo se renombra |
| | `applies` | `"INCOME" \| "EXPENSE"` | **de acá sale la dirección del movimiento**: al crear uno, `type = category.applies`. No se valida contra nada (no hay error de "no coincide"), pero define si suma o resta |
| | `position`, `isActive` | — | orden de display; las inactivas no se ofrecen |

### El signo no viene en el número

`amount` es siempre positivo. Para mostrar el movimiento con signo:

```js
const SIGN = {
  ORDER_DEPOSIT: +1, ORDER_PAYMENT: +1, ORDER_REFUND: -1,
  INCOME: +1, EXPENSE: -1,
};
const signed = SIGN[movement.type] * movement.amount;
```

Los totales que devuelve el backend (`totals`, `summary`, `byCategory`, `byType`) **ya vienen con
signo aplicado**: un `byCategory.sueldos.total` de `-25000` significa que se pagaron 25.000.

### Solo el efectivo entra al arqueo

`expectedCashAmount` suma **únicamente** los movimientos con `channel: "CASH"`. Las transferencias van
a `transferTotal` porque no están en el cajón: contarlas haría que la diferencia mienta siempre. En la
UI conviene mostrarlas como dos columnas separadas, no como un total único.

Y `transferTotal` es **solo informativo**: no se cuenta al cerrar, no tiene esperado ni diferencia. Es
"cuánto entró hoy por transferencia", nada más. No pidas un conteo del banco en el formulario de
cierre — el backend lo ignora.

### 1.1 `totals` contesta DOS preguntas, y no se suman entre sí

Este es el error fácil de cometer al armar la pantalla: `expectedCashAmount` **incluye el fondo de
apertura** y `movedTotal` **no**. Sumarlos cuenta la apertura dos veces.

| Bloque | Campos | Qué contesta |
|---|---|---|
| **Movido en el turno** | `cashNet`, `transferTotal`, `movedTotal` | "¿Cuánto se movió hoy?" — la actividad, sin el fondo con el que se abrió |
| **Arqueo del cajón** | `expectedCashAmount` → `countedCashAmount` → `cashDifference` | "¿Cuánta plata tendría que haber en el cajón, y cuánta hay?" |

Mostralos como dos bloques separados. Ejemplo con apertura de $2.000, un ingreso de $3.500 en
efectivo y una transferencia de $9.000:

```
Movido en el turno          Arqueo del cajón
  Efectivo      $ 3.500       Apertura      $ 2.000
  Transferencia $ 9.000       Esperado      $ 5.500   (2.000 + 3.500)
  ─────────────────────       Contado       $ 5.400
  Total        $ 12.500       Diferencia    –$ 100
```

`movedTotal = cashNet + transferTotal`, los dos con signo (un egreso resta). En un turno cerrado
salen del arqueo firmado, no de recalcular los movimientos.

> [!warning] Leé los montos de `totals`, no de la fila
> `session.expectedCashAmount` y compañía son las **columnas** de la base: en un turno ABIERTO vienen
> en `null`, porque son snapshots que se escriben al cerrar. El número en vivo está en
> `session.totals.expectedCashAmount`. En un turno cerrado los dos coinciden — pero si leés siempre
> de `totals` no tenés que acordarte de la diferencia.

`summary` (en `GET /:id` y en la respuesta del cierre) trae **solo los ejes**: `byType`, `byCategory`
y `count`. Los netos no están ahí a propósito: ya viajan en `totals`, y tener el mismo número en dos
lugares es pedir que algún día muestren cosas distintas.

### `expectedNegative`: el aviso de cajón en rojo

`totals.expectedNegative` es `true` cuando el efectivo esperado dio **negativo** — o sea, los egresos
cargados superan lo que entró. En un cajón real eso es imposible, así que casi siempre significa que
**falta registrar un ingreso** (el clásico: el dueño pagó un insumo de su bolsillo y no anotó la
plata que puso).

El backend **no lo bloquea**, solo avisa: el turno sigue operando y se puede cerrar igual. Pintalo
como advertencia —no como error— en la pantalla de caja, en la ficha del turno y en el formulario de
cierre, con un texto del estilo *"el cajón da negativo: ¿falta cargar un ingreso?"*. Viaja en el
`totals` de `/current`, del cierre y del detalle; en un turno cerrado se deriva del arqueo firmado.
Cero no cuenta como negativo: una caja vacía cuadra.

---

## 2. Endpoints (`/cash-register`, cookie)

`ADMIN` y `STAFF` operan el turno. El **catálogo de etiquetas es solo `ADMIN`** (es configuración, no
operación).

| Método | Ruta | Body / query | Devuelve |
|---|---|---|---|
| GET | `/cash-register/current` | — | `{ session, shiftSugerido }` — el turno abierto con `movements` (**los últimos primero**), `totals` en vivo y `abiertaHaceHoras`/`olvidada`. **`session: null` con 200** si no hay ninguno; `shiftSugerido` viene igual |
| POST | `/cash-register/open` | `{ openingAmount?, shift?, note? }` | `201 { message, session }` — sin monto arranca con lo que quedó del cierre anterior; sin `shift`, con el turno que corresponde a la hora |
| POST | `/cash-register/close` | `{ countedCashAmount, withdrawnCashAmount?, note? }` | `{ message, session }` con el arqueo. **Deja la caja cerrada** |
| POST | `/cash-register/movements` | `{ channel, amount, categoryId, payee?, note? }` | `201 { message, movement }` |
| GET | `/cash-register/summary` | `?from=&to=` (ISO) | `{ from, to, byType, byChannel, byCategory }` |
| GET | `/cash-register` | `?from=&to=&limit=&offset=` (`limit` ≤ 100, default 20) | `{ sessions, total, limit, offset }` |
| GET | `/cash-register/:id` | — | `{ session }` con `movements`, `summary`, `totals` y `orders` (las que archivó ese turno). Abierto → totales en vivo + `ordersToClose`; cerrado → el snapshot |
| GET | `/cash-register/:id/export` | — | **binario `.xlsx`** (no JSON) — ver §5.1 |
| GET | `/cash-register/export` | `?from=&to=` | **binario `.xlsx`** del período: todos los turnos del rango con su detalle |
| GET | `/cash-register/categories` | `?includeInactive=true` | `{ categories }` |
| POST | `/cash-register/categories` | `{ key, label, applies?, position? }` | `201 { message, category }` — **ADMIN** |
| PATCH | `/cash-register/categories/:id` | `{ label?, applies?, position?, isActive? }` | `{ message, category }` — **ADMIN** |
| DELETE | `/cash-register/categories/:id` | — | `{ message }` — **ADMIN** |

> **`{ session: null }` con 200 no es un error.** "No hay caja abierta" es un estado normal de la
> operación: la pantalla tiene que mostrar el botón "Abrir caja", no un cartel de error.

---

## 3. Los tres estados de la pantalla

1. **Módulo apagado** (`cashRegisterEnabled: false`) → la sección no existe.
2. **Sin turno abierto** (`session: null`) → formulario de apertura: **el turno** (tres botones, con
   `shiftSugerido` ya marcado — §5.2), el `openingAmount` (precargado con lo que quedó del cierre
   anterior) y la nota. Y, si querés, el link al historial.
3. **Turno abierto** → el tablero, con los **dos bloques de la §1.1**: "movido en el turno"
   (`cashNet` / `transferTotal` / `movedTotal`) y "arqueo del cajón" (`expectedCashAmount`), más la
   lista de movimientos, el botón de movimiento manual y el de cierre.

En el estado 3, `totals.cashDifference` es `null` (todavía no se contó nada) — no lo pintes como 0.

El estado 2 es **el estado normal de la mañana**, no un problema: mientras no haya turno abierto, un
cobro en efectivo o por transferencia devuelve `409 CASH_SESSION_NOT_OPEN`. Ese error, tanto en la
pantalla de caja como en la de órdenes, se resuelve con un botón "Abrir caja" — es lo primero que
hace el local al arrancar el día.

Y si el turno viene con **`olvidada: true`** (más de 16 h abierto, `abiertaHaceHoras` dice cuántas),
mostrá un banner tipo *"esta caja está abierta desde hace 19 horas — ¿la cerrás?"* con el botón de
cierre al lado. **No la cierres desde el front**: cerrar es declarar un conteo, y eso lo hace una
persona. El aviso no bloquea nada: la caja sigue operando normal.

---

## 4. Cargar un egreso (el caso "sueldos" e "insumos")

```http
POST /cash-register/movements
{ "channel": "CASH", "amount": 20000,
  "categoryId": 1, "payee": "Juan Pérez", "note": "quincena de julio" }
```

**No se manda `type`.** Lo da la etiqueta: `movement.type` sale de `category.applies`
(`sueldos` → `EXPENSE`, `aporte-cambio` → `INCOME`). Si el body igual trae un `type`, el backend lo
**ignora en silencio** — no rompe, pero tampoco decide nada; no lo uses para elegir la dirección en
el form, porque no tiene efecto.

Reglas para el form:

- **`categoryId` es obligatorio.** Un egreso sin etiquetar no se puede reportar, que es el único
  motivo por el que existe el catálogo. Cargá el picker desde `GET /categories` **filtrando las
  `isSystem`**: "Venta" y "Devolución" son de los cobros de órdenes, y mandarlas da
  `400 CASH_CATEGORY_RESERVED`.
- **La etiqueta manda sobre la dirección.** `type = category.applies`, literal: elegir "Sueldos"
  (`EXPENSE`) hace que el movimiento reste, y elegir "Aporte de cambio" (`INCOME`) hace que sume. Así
  que **no pongas un selector de ingreso/egreso separado del de etiqueta** — o quedan dos controles
  que dicen lo mismo y uno de los dos no tiene efecto. Si querés un form en dos pasos, usá `applies`
  para filtrar el picker (paso 1: "¿entra o sale?" → paso 2: solo las etiquetas de ese lado).
- **`amount` siempre positivo**, sin signo, sin separadores de miles al enviar.
- `payee` y `note` son opcionales pero valen la pena: son lo que hace legible el arqueo tres semanas
  después.

### Armar la fila de la lista

Un movimiento trae tres ejes independientes — no los mezcles en un solo texto:

| Eje | De dónde sale | Dónde va |
|---|---|---|
| **Origen** | `order` presente → tienda/bot (según `order.origin`); `order: null` → lo cargó un humano del panel | Ícono |
| **Quién** | de orden: `order.contactName ?? order.user.username` · manual: `createdByName` | Título |
| **Contexto** | de orden: `Orden #{order?.id ?? orderId}` · manual: `payee` | Subtítulo |
| **Motivo** | `category.label` | Chip — **siempre acá, nunca en el título** |
| **Dirección** | color/signo de `amount` con `SIGN[movement.type]` (arriba) | Monto |

**El chip no se deriva del `type`.** Sale de `category.label` para *todas* las filas, automáticas
incluidas: un `ORDER_PAYMENT` ya viene con la etiqueta reservada `venta` asignada por el backend, así
que el chip "Venta" es el dato real y no una traducción del front. Lo mismo vale para los contadores
por etiqueta: se cuentan por `category.key`, sin mapear tipos.

`type` no se muestra: la dirección ya se lee en el color/signo del monto, y `category.label` ya dice
el motivo. Un "Cobro" al lado de un chip "Venta" repite la misma información dos veces. La única
distinción que el chip **no** puede hacer es seña vs. cobro total (las dos comparten la etiqueta
`venta`) — si hace falta mostrarla, va en el subtítulo, no en un campo aparte.

---

## 5. Cerrar el turno

```http
POST /cash-register/close
{ "countedCashAmount": 17400, "withdrawnCashAmount": 15000, "note": "faltan 90" }
```

La respuesta trae `expectedCashAmount`, `countedCashAmount` y `cashDifference`. Mostralos juntos, y la
diferencia con color (negativo = falta). **Pedí confirmación antes de enviar**: un turno cerrado es
inmutable, no se reabre, y su arqueo es un snapshot que no se recalcula nunca — si hubo un error se
corrige con un movimiento manual en el turno siguiente, con nota, como en una caja real.

**`withdrawnCashAmount` es opcional**: lo que se retira del cajón al cerrar (la *caja grande*). Lo que
queda —la *caja chica*, `pettyCashAmount = contado − retirado`— vuelve en la respuesta y es lo que el
backend va a proponer como monto de apertura del turno siguiente. Sin ese campo no se retira nada y
queda todo. Si el retiro supera lo contado, `409 CASH_WITHDRAWAL_EXCEEDS_COUNT` — validalo en el form.

> **Cerrar cierra.** Después del `close` no hay turno abierto: `GET /current` devuelve
> `{ session: null }` y la pantalla vuelve al estado 2. Mandá al usuario a esa vista, no esperes un
> turno nuevo en la respuesta. Cuando alguien abra de nuevo, `POST /open` **sin body** ya trae
> precargado lo que quedó en el cajón.

### 5.1 Descargar el turno en Excel

`GET /cash-register/:id/export` devuelve un **`.xlsx` binario**, no JSON. Sirve para el turno abierto
también (sale sin arqueo, con el esperado en vivo). Tres hojas: el arqueo, el detalle de movimientos y
el resumen por etiqueta.

Es el reemplazo del "imprimir el cierre": se imprime igual y además el contador lo puede sumar aparte.
Pone el botón en el detalle del turno y en cada fila del historial.

```js
const res = await fetch(`${API}/cash-register/${id}/export`, { credentials: "include" });
if (!res.ok) throw new Error((await res.json()).error.code);

// El nombre viene del backend (caja-turno-7-2026-07-29.xlsx) y está expuesto por CORS.
const cd = res.headers.get("Content-Disposition") ?? "";
const filename = cd.match(/filename="(.+?)"/)?.[1] ?? `caja-turno-${id}.xlsx`;

const url = URL.createObjectURL(await res.blob());
Object.assign(document.createElement("a"), { href: url, download: filename }).click();
URL.revokeObjectURL(url);
```

Dos detalles: **no le pongas `Accept: application/json`** al request, y si usás un wrapper de fetch que
parsea JSON automáticamente, saltealo para esta ruta. Los errores (404 del flag o del turno) **sí**
vienen como JSON con el shape de siempre, así que chequeá `res.ok` antes de tratarlo como blob.

**El mes entero**: `GET /cash-register/export?from=2026-07-01&to=2026-07-31` — mismo mecanismo de
descarga, tres hojas (un renglón por turno, todos los movimientos del período, y los totales). Es el
archivo que se le pasa al contador. Las fechas van como `YYYY-MM-DD` y el backend las toma como
**días locales completos**: el `to` incluye todo ese día, así que `to=2026-07-31` sí trae el 31.

---

## 5.2 El turno: matutino, vespertino o nocturno

Cada turno se llama por su franja. **Lo elige quien abre la caja**, con el que corresponde a la hora
ya preseleccionado.

```js
const SHIFT_LABELS = {
  MORNING: "matutino",
  AFTERNOON: "vespertino",
  NIGHT: "nocturno",
};
```

**En el formulario de apertura**: tres botones (o un select), con `shiftSugerido` de `/current` ya
marcado. La persona confirma o toca otro — abrir el vespertino una hora antes es normal.

```http
POST /cash-register/open
{ "shift": "AFTERNOON" }          ← opcional: sin esto se usa el de la hora
```

`shift` inválido → 400 con el mensaje en `errors.shift`. El turno **no se puede cambiar después de
abrir**: si alguien se equivocó, se cierra y se abre de nuevo.

**En el resto de la UI**: usá `session.shift` para titular ("Turno vespertino") en vez del `id`. El
`id` no es un nombre — es un autoincrement global, así que el primer turno de un local puede ser el
`#487`; dejalo para soporte, en chico. `shift` viene `null` solo en los turnos anteriores al
2026-09-05: ahí caé a la fecha y la hora de apertura.

### El horario que decide la sugerencia

`cashShiftStarts` en la config del tenant (`PATCH /tenant-config/:id` — **esto lo edita él**): a qué
hora **arranca** cada turno.

```json
{ "cashShiftStarts": {
  "morning":   "06:00",
  "afternoon": "13:00",
  "night":     "20:00"
}}
```

Son tres horas de **inicio**, no rangos: el día queda partido en tres solo. `null` = los defaults de
arriba. Los tres campos son obligatorios si mandás el objeto, cada uno `HH:MM` en 24 h, y **no puede
haber dos a la misma hora** (400, mensaje en `errors.cashShiftStarts`). Validalo en el form para no
depender del roundtrip.

Lo único que hace este horario es decidir qué turno viene presugerido. **No abre la caja, no la
cierra, no la vence y no bloquea ningún cobro** — si está mal cargado, lo peor que pasa es que
proponga el nombre equivocado y la persona toque otro botón. (Existió un `cashSchedule` que sí hacía
todo eso; se eliminó el 2026-09-04.)

## 6. Los cobros de las órdenes caen solos

Cada cobro registrado en una orden (seña, transferencia confirmada, cobro total, devolución) genera
**automáticamente** un movimiento en el turno abierto, salvo los de MercadoPago (`GATEWAY`), que no
pasan por el cajón. No hay nada que hacer desde el frontend: aparecen en `movements` con su `type`
`ORDER_*`, su `orderId` y **con su etiqueta reservada ya asignada** por el backend (`venta` para la
seña y el cobro, `devolucion` para la devolución). Por eso el chip y el reporte por etiqueta salen
solos, sin que el front traduzca nada — ver §4.

Corolario importante, y **cambio de comportamiento en el flujo de órdenes** con la caja habilitada:

> Confirmar un cobro en efectivo o por transferencia **sin turno abierto falla** con
> `409 CASH_SESSION_NOT_OPEN`, y la orden **no queda cobrada**. Lo mismo al pasar una orden en efectivo
> a `COMPLETED` (donde el cobro se registra solo: "entregar es cobrar").
>
> Desde 2026-09-04 esto pasa **más seguido**: antes, con horario cargado, el turno se abría solo al
> primer cobro. Ahora no hay automatismo — si nadie abrió la caja, el cobro se rechaza. Es la razón
> por la que ese 409 tiene que llevar un botón "Abrir caja", no un toast rojo.

Manejalo en las pantallas de órdenes: si aparece ese código, el mensaje útil es *"Abrí la caja antes de
cobrar"* con un link al módulo — no un error genérico. Completar una orden **ya cobrada** no exige
turno abierto (no hay plata nueva que anotar).

---

## 7. Reporte por etiqueta

```http
GET /cash-register/summary?from=2026-07-01&to=2026-07-31
```

```json
{
  "byType":    { "ORDER_PAYMENT": 850000, "EXPENSE": -128000, "INCOME": 4000 },
  "byChannel": { "CASH": 610000, "TRANSFER": 116000 },
  "byCategory": {
    "venta":   { "categoryId": 9, "label": "Venta", "total": 850000, "count": 213 },
    "sueldos": { "categoryId": 1, "label": "Sueldos", "total": -100000, "count": 4 },
    "insumos": { "categoryId": 2, "label": "Insumos", "total": -28000, "count": 9 }
  }
}
```

Cruza turnos: es el reporte del mes, no del turno.

**`byCategory` cubre el 100 % de la plata**, cobros de órdenes incluidos: desde que esos movimientos
llevan etiqueta reservada, no queda ninguno sin etiquetar, y la suma de este eje coincide con la de
`byType`. Ojo con eso al armar un gráfico de "en qué se va la plata": si listás `byCategory` tal
cual, la fila `venta` es una barra gigante de ingresos que aplasta a todas las demás. Para esa
pregunta filtrá los `total < 0` — que es exactamente lo que hace `egresosPorEtiqueta` del dashboard
(§9).

---

## 8. Códigos de error

| Código | HTTP | Qué mostrar |
|---|---|---|
| `CASH_REGISTER_DISABLED` | 404 | Ocultar el módulo (no debería llegar acá si chequeaste el flag) |
| `CASH_SESSION_ALREADY_OPEN` | 409 | "Ya hay una caja abierta" — refrescá `/current` |
| `CASH_SESSION_NOT_OPEN` | 409 | **Botón "Abrir caja"**, no un error: es el estado normal antes de que alguien abra el turno |
| `CASH_WITHDRAWAL_EXCEEDS_COUNT` | 409 | "No podés retirar más de lo que contaste" — `details` trae los dos montos |
| `CASH_SESSION_NOT_FOUND` | 404 | Turno inexistente |
| `CASH_CATEGORY_INACTIVE` | 409 | Etiqueta desactivada: recargá el catálogo |
| `CASH_CATEGORY_NOT_FOUND` | 404 | Recargá el catálogo |
| `CASH_CATEGORY_DUPLICATE` | 409 | "Ya existe una etiqueta con esa clave" |
| `CASH_CATEGORY_RESERVED` | 400 | Se tocó una etiqueta del sistema: filtrala del picker, y en el ABM permitile solo renombrar |
| `CASH_CATEGORY_IN_USE` | 409 | No se puede borrar: ofrecé **desactivar** (`isActive: false`) |

Todos con el shape estándar: `{ "error": { "message", "code", "details"? } }`.

---

## 9. En el dashboard: `cobranzas` y `caja`

`GET /stats/dashboard` (`body.dashboard`) trae dos secciones nuevas, además de un KPI:

```jsonc
{
  "kpis": {
    "revenue":   { "current": 850000, "previous": 700000, "changePct": 21.43 }, // facturado
    "collected": { "current": 812000, "previous": 690000, "changePct": 17.68 }  // cobrado (nuevo)
  },

  "cobranzas": {
    "facturado": 850000,   // órdenes COMPLETED del período
    "cobrado":   812000,   // plata que entró, NETA de devoluciones
    "brecha":     38000,   // facturado − cobrado
    "devuelto":    2000,
    "cobros":        47,   // cantidad de cobros (no cuenta devoluciones)
    "porVia": { "CASH": 610000, "TRANSFER": 116000, "GATEWAY": 86000 }
  },

  // null si el tenant no tiene el módulo de caja habilitado.
  "caja": {
    "turnos": 62, "turnosCerrados": 61, "turnoAbierto": true,
    "ingresosManuales": 4000,
    "egresos": -128000,                       // negativo
    "egresosPorEtiqueta": [                   // de mayor egreso a menor
      { "key": "sueldos", "categoryId": 1, "label": "Sueldos", "total": -100000, "count": 4 },
      { "key": "insumos", "categoryId": 2, "label": "Insumos", "total": -28000, "count": 9 }
    ],
    "diferenciaAcumulada": -350,              // suma de arqueos; negativo = faltó plata
    "turnosConDiferencia": 7,
    "resultadoAproximado": 688000
  }
}
```

Cómo leerlo en la UI:

- **`brecha` positiva** = se entregó más de lo que se cobró (una transferencia que nadie confirmó, un
  saldo de seña sin cerrar). **Negativa** = entró plata de algo que todavía no salió, lo normal en un
  tenant que cobra seña. No la pintes como "error" en ninguno de los dos casos: es información.
- **`caja: null` no es cero.** Si el tenant no lleva caja, no muestres el bloque — cero egresos por no
  llevar caja no es lo mismo que cero egresos.
- **`resultadoAproximado` = cobrado − egresos + ingresos manuales.** Si lo mostrás, aclarale al usuario
  que **no es un resultado contable**: no descuenta el costo de la mercadería (el sistema no lo tiene)
  y las dos ventanas no son idénticas (los cobros se cuentan por fecha, los turnos por apertura, ver
  `meta.criteria`). "¿Me quedó plata este mes?" sí; "¿gano dinero?" no.
- **`diferenciaAcumulada`** es el dato que sirve para una alerta: si viene siempre negativa, hay algo
  que revisar en la operación.
- **Varios turnos por día es normal** (mañana, tarde, noche): `turnos: 62` en 30 días no es un bug.

## 10. Detalles que ahorran un ida y vuelta

- **`key` de etiqueta**: slug en minúsculas, `^[a-z0-9]+(-[a-z0-9]+)*$` (`insumos`,
  `aporte-cambio`). Generalo desde el `label` en el form, pero mostralo — es lo que va a ver en los
  reportes.
- **No ofrezcas borrar etiquetas usadas**: si `count > 0` en el summary, el botón útil es
  "desactivar". Borrar solo funciona con las que nunca se usaron.
- **El catálogo arranca con 7 etiquetas propias** sembradas al habilitar la caja (`sueldos`,
  `insumos`, `proveedores`, `servicios`, `retiro`, `aporte-cambio`, `apertura`) **más 2 reservadas**
  (`venta`, `devolucion`, con `isSystem: true`). No hace falta pantalla de onboarding.
- **En el ABM de etiquetas, las `isSystem` van con el botón de borrar y el switch de activo
  deshabilitados**, y solo editable el nombre. Cualquier otra cosa devuelve 400.
- **No hay conteo por denominación de billete.** Se declara un total y listo.
- **Cancelar una orden ya cobrada NO genera una devolución automática en la caja.** Si el negocio
  devuelve la plata, es un movimiento manual (`EXPENSE`, etiqueta "Ajuste" o similar) o una devolución
  registrada en la orden. Es a propósito: enganchar la cancelación significaría que cancelar puede
  fallar por no haber caja abierta.
