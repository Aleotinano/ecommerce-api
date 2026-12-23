---
tags: [servicio, dominio/despacho, dominio/ordenes, dominio/caja]
estado: en-curso
ultima-revision: 2026-09-28
lado: backend
---

# Despacho

> [!warning] En curso — trabajo por fases (2026-09-27 / 28)
> El despacho pasó de «un sello sobre la orden» a **vueltas por cadete** con **entrega separada de la
> rendición**. El backend de las vueltas, de la rendición y de «Mis envíos» (lo que marca el
> repartidor desde su cuenta) está completo; el admin tiene «En reparto» y «Entregados» con la
> rendición, y el repartidor tiene «Mis envíos». Faltan los ajustes de Pendientes. El orden de
> lo que sigue está en [[#Estado y próximos pasos]]. Los roles y la cuenta del repartidor están en
> [[Roles]].

## Propósito

Llevar el reparto del día desde que un pedido se asigna hasta que la plata que cobró el cadete entra al
negocio. Contesta tres preguntas, que son las tres pestañas del panel:

| Pestaña | Pregunta | Estados |
| --- | --- | --- |
| Pendientes | ¿qué falta asignar? | `PENDING` |
| En reparto | ¿qué está en la calle y qué espera salir, y qué pide una acción? | `ASSIGNED`, `IN_TRANSIT`, `FAILED_ATTEMPT`, `RETRY` |
| Entregados | ¿cuánta plata tiene cada cadete y cuándo la rinde? | `DELIVERED` (y `SETTLED` una vez rendida) |

La referencia de comportamiento y copy es el mockup del usuario (artifact
`claude.ai/artifact/5chkL7thC8PAnGVWGcpZDG`). La spec escrita que vino con él («Despacho ·
Especificación de implementación») se escribió sin mirar el código —habla de `Shipment`, server
actions, ids `cuid`, montos `Int`—: donde choca, ganan el código y el mockup.

## La decisión que ordena todo: entregado ≠ completado

Pasar una orden a `COMPLETED` baja el stock, escribe el libro de cobros (`buildSettlementEntries`) y
anota en caja (`recordOrderPayments`, que exige turno abierto). Si «Entregado» fuera `COMPLETED`, la caja
registraría plata que sigue en el bolsillo del cadete. Por eso:

- **Entregar solo sella** `Order.deliveredAt`. No cobra ni completa.
- **La rendición completa en lote**: ahí entra el cobro al libro y a la caja, en el turno en que se
  rinde.
- **El stock baja al ENTREGAR** (`Order.stockCommittedAt`), no al rendir: la mercadería ya se fue, y
  esperar a la rendición dejaba al catálogo vendiendo durante horas algo que no está. «Deshacer» lo
  devuelve. `completeOrderInTx` saltea el descuento si ya está sellado. Decisión del usuario, 2026-09-27.

Lo que esto mueve y cómo quedó cubierto:

- **Estadísticas**: la ventana es por `createdAt` (`modules/stats/lib/queries.js`), así que el día no
  cambia. Una entregada sin rendir no suma facturación hasta que se rinde; lo cobrado se cuenta por
  `confirmedAt` = la hora de la rendición, que es cuando la plata entró de verdad.
- **SLA**: el reloj de `READY` (`statusChangedAt`) sigue corriendo mientras el pedido viaja. Se cubre
  del lado del panel (no pintar el semáforo de un pedido en reparto). *Pendiente en el admin.*
- **Archivado**: solo se archiva lo terminal, así que lo entregado sin rendir sobrevive al cierre del
  turno —es lo deseado: la plata sigue en la calle—. El resumen previo al cierre
  (`summarizeArchivable`) suma `unsettledDeliveries` por cadete para avisarlo antes de firmar.
- **Cancelar** una entregada → 409 `ORDER_ALREADY_DELIVERED` (primero se deshace la entrega).
- **`PATCH /orders/:id` a `COMPLETED`** sobre una orden que está en una vuelta → 409
  `ORDER_IN_DELIVERY_RUN`: su plata entra por la rendición. Decisión del usuario.
- **Tracking del cliente**: `deliveryStatus` (PENDING / EN_ROUTE / DELIVERED) sale ahora del estado
  derivado. `EN_ROUTE` es «salió la vuelta», no «tiene cadete»: antes el cliente leía «Ya salió del
  local» con solo asignarlo.

## Modelo de datos

Migración `20260927120000_delivery_runs` (con backfill: lo despachado y abierto pasó a una vuelta por
cadete ya salida, porque hasta ahí asignar y salir eran el mismo instante).

- **`DeliveryRun`** — una SALIDA de un cadete. `createdAt` es el reloj de «Sin salir», `departedAt`
  separa «Por salir» de «En camino», `lastEventAt` es el reloj de «Sin novedades» (lo corren la salida,
  cada entrega, cada «no estaba» y cada reintento). **Una sola vuelta por salir por cadete** (índice
  único parcial `DeliveryRun_courier_pending_key`): esa es «su próxima vuelta», adonde cae lo que se le
  asigna mientras está en la calle. Una vuelta no se cierra: termina cuando no le quedan pedidos, y eso
  se deriva.
- **`CourierSettlement`** — una rendición (parcial o total): `expectedCash`, `transferTotal`,
  `receivedCash`, `difference` (= recibido − esperado, CHECK) y `note` (obligatoria si hay diferencia,
  CHECK). `cashSessionId` sin FK. Es snapshot, como el arqueo.
- **`Order`** suma: `deliveryRunId` + `runPosition`, `attemptFailedAt` / `attemptFailedReason` /
  `retryQueuedAt`, `deliveredAt` / `deliveredById` / `deliveredBy` (`DeliveryActor`: `STAFF` |
  `COURIER`), `collectedVia` (la respuesta a «¿Cómo pagó?», CASH | TRANSFER), `stockCommittedAt` y
  `courierSettlementId`. `Order.courierId` se conserva (lo leen la hoja de ruta, el wa.me, el
  storefront); `dispatchedAt` pasa a significar «asignado».
- **FKs compuestas** `(deliveryRunId, courierId)` y `(courierSettlementId, courierId)`: la base rechaza
  una orden de un cadete colgada de la vuelta o la rendición de otro. Varios CHECK impiden filas a medio
  escribir (`Order_delivery_run_check`, `Order_attempt_failed_check`, `Order_delivered_check`,
  `Order_collected_via_check`, `Order_settlement_check`).
- **`CashMovement.courierSettlementId`** — el movimiento de la diferencia de rendición.

## El estado de reparto se DERIVA

`modules/orders/lib/delivery-state.js` (puro, sin base). No es una columna ni un `OrderStatus`: la orden
sigue `READY` mientras viaja.

```
deliveryStateOf(order, run = order.deliveryRun):
  no DELIVERY o CANCELLED           → null
  COMPLETED                         → SETTLED
  deliveredAt                       → DELIVERED
  sin deliveryRunId                 → PENDING
  !run.departedAt                   → ASSIGNED
  retryQueuedAt                     → RETRY
  attemptFailedAt                   → FAILED_ATTEMPT
  sino                              → IN_TRANSIT
```

Si la orden tiene vuelta y no vino cargada, **falla** (`DELIVERY_RUN_NOT_LOADED`, 500) en vez de adivinar
si salió. Por eso `deliveryRun` va en el include compartido (`orderItemsInclude`).

`DELIVERY_ACTIONS` es la tabla de qué acción vale desde qué estado, y `assertDeliveryAction` tira el 409
correspondiente. Los endpoints no escriben condiciones propias.

`collectionOf(order)` es cuánto trae el cadete por vía: la MISMA cuenta que hace
`buildSettlementEntries` con el canal de «¿Cómo pagó?». Sale de `pending` y no de
`pendingByChannel().CASH` salvo en MIXED (con una seña por transferencia, lo que falta es el total menos
la seña). La usan la rendición, el `collect` de cada orden, la hoja de ruta y el wa.me del cadete.

## La rendición y la caja

`POST /couriers/:id/settlements` `{ orderIds, receivedCash, note? }`, todo en una transacción:

1. Bloquea las órdenes (`FOR UPDATE`) y relee las entregadas sin rendir del cadete. Si no son las que el
   admin tenía en pantalla → 409 `SETTLEMENT_OUT_OF_DATE`.
2. Diferencia ≠ 0 sin nota → 400 `SETTLEMENT_NOTE_REQUIRED`.
3. Con caja prendida y sin turno → 409 `CASH_SESSION_NOT_OPEN` **sin escribir nada**. Con caja apagada,
   solo cierra.
4. Completa cada orden con `completeOrderInTx` (extraída de `updateOrderStatus` porque `$transaction`
   no se anida). **Las transferencias que declaró el cadete quedan confirmadas** por la rendición: el
   cliente manda el comprobante por WhatsApp y el admin lo mira; no se exige comprobante. Decisión del
   usuario.
5. La **Diferencia de rendición** entra como movimiento propio del turno: `INCOME` o `EXPENSE` en
   efectivo con la etiqueta reservada `diferencia-rendicion`
   (`modules/_frozen/cash-register/settlement-difference.js`). Sin él, el cajón tendría otra cosa que lo
   esperado y el arqueo lo mostraría como faltante. «Diferencia de rendición», nunca
   faltante/sobrante: esas palabras son del arqueo.

## Endpoints

| Método | Ruta | Qué hace | Permiso |
| --- | --- | --- | --- |
| POST | `/orders/:id/dispatch` `{courierId}` | Asigna: entra a la vuelta por salir del cadete (la crea si no hay). A otro cadete = lo pasa a la vuelta por salir del nuevo y limpia el «no estaba». Una `NEW` da 409 `ORDER_NOT_IN_PRODUCTION`: primero se prepara | `despacho` |
| POST | `/delivery-runs/:id/depart` | «Marcar que salió»: la vuelta entera | `despacho` |
| POST | `/orders/:id/delivery/failed` `{reason?}` | «No estaba» | `despacho` |
| POST | `/orders/:id/delivery/retry` | «Reintentar al final» | `despacho` |
| POST | `/orders/:id/delivery/postpone` | «Dejar para la próxima» (a la vuelta por salir del mismo cadete) | `despacho` |
| POST | `/orders/:id/delivery/delivered` `{channel?}` | Entregar: sella, baja el stock, NO cobra | `despacho` |
| DELETE | `/orders/:id/delivery/delivered` | «Deshacer», mientras no se rindió; devuelve el stock | `despacho` |
| PATCH | `/orders/:id/location` `{addressMapsUrl}` | «Actualizar ubicación». Si el link trae coordenadas se guardan (`modules/orders/lib/maps-url.js`); si es corto, las viejas se borran | `despacho` |
| GET | `/couriers/:id/settlement` | El paso de la rendición: órdenes, efectivo esperado, transferencias | `despacho` |
| POST | `/couriers/:id/settlements` | Confirmar la rendición | `despacho` |
| GET | `/couriers/:id/route` | Hoja de ruta + wa.me (ya no incluye lo entregado) | `despacho` |

Desde su cuenta, el repartidor hace un subconjunto de esto sobre SUS pedidos: salir, entregar, «no
estaba», reintentar, dejar para la próxima y deshacer una entrega que todavía no se rindió, por `/me/...` (permiso `mis-envios`). Usan los mismos casos
de uso con `courierActor`; lo de otro cadete da 404. La entrega queda `deliveredBy: "COURIER"`,
`deliveredById: null`. Detalle en [[Roles#«Mis envíos» (`/me`, permiso `mis-envios` = solo Repartidor)]].

Toda respuesta de orden del backoffice trae el bloque de reparto: `deliveryState`, `deliveryRun {id,
createdAt, departedAt, lastEventAt}`, `runPosition`, los sellos del intento fallido y de la entrega,
`collectedVia`, `courierSettlementId` y `collect {CASH, TRANSFER}`.

Errores propios: `ORDER_NOT_ASSIGNED`, `ORDER_NOT_DEPARTED` (entregar desde «Por salir» es 409, no
sella la salida de paso), `DELIVERY_ALREADY_FAILED`, `DELIVERY_NOT_FAILED`, `ORDER_ALREADY_DELIVERED`,
`ORDER_ALREADY_SETTLED`, `ORDER_NOT_DELIVERED`, `RUN_NOT_FOUND`, `RUN_ALREADY_DEPARTED`, `RUN_EMPTY`,
`NOTHING_TO_SETTLE`, `SETTLEMENT_OUT_OF_DATE`, `SETTLEMENT_NOTE_REQUIRED`, `ORDER_IN_DELIVERY_RUN`.

Concurrencia: toda acción bloquea la orden (`lockOrders`) y, si toca vueltas, después el cadete
(`lockCourier`) — **siempre en ese orden**, o dos acciones cruzadas se esperan para siempre.

## Los relojes (del lado del panel)

«Sin salir hace Xm» (> 15 min desde `run.createdAt`) y «Sin novedades hace Xm» (> 30 min desde
`run.lastEventAt`). Se miden **por vuelta**, no por pedido: medidos por pedido, un cadete que va
entregando normal se pintaba entero de naranja. Viven en el admin
(`components/dashboard/pages/dispatch/utils/run.ts`) porque dependen de la hora. El header dice «N para
resolver» contando **por cadete** en cada reloj.

## Del lado del admin (repo `e-commerce-nextjs-1`, `apps/admin`)

Hecho:
- **La página es el mapa; la navegación vive en el riel** (decisión del usuario, 2026-09-28). El mapa
  (`ui/DispatchMap.tsx`) ocupa la página con los pedidos como puntos: tocar uno pendiente lo tilda y
  lleva el riel a «Pendientes»; tocar uno en la calle abre su menú. El riel
  (`panel/DispatchPanelBody.tsx`) tiene arriba las pestañas Pendientes / En reparto / Entregados con
  `Segmented` (con `count`) y debajo la lista de la elegida; en Pendientes, el «asignar» va al pie,
  fuera del scroll. El menú de un pedido y la rendición OCUPAN el riel, con su card de comando y su
  «Volver» a la lista. En el celular el riel es la hoja inferior (modal), así que sobre el mapa hay un
  «Ver pedidos» que la abre. Las filas están pensadas para el ancho del riel: dirección y estado
  debajo del título, a la derecha solo el monto.
- «En reparto»: `ui/OnRouteList.tsx` + `ui/OnRouteRow.tsx` (dos `ListGroup`, «En camino» / «Por
  salir»; `ListRow` con `tone="warning"` para la barra naranja). El menú por estado está declarado como
  datos en `utils/deliveryActions.ts`; el riel del pedido es `panel/DeliveryOrderBody.tsx` con sus
  pasos en `panel/sections/delivery/` («¿Cómo pagó?», «No estaba», cambiar repartidor, ubicación).
- `ListRow` ganó `tone` (`neutral` | `warning`) y un `min-w-0` que le faltaba; `Segmented` ganó
  `count` y `whitespace-nowrap`.

- «Entregados» (`ui/DeliveredList.tsx`): un `ListGroup` por cadete con efectivo y transferencias,
  «Todo entregado» cuando no le queda nada en la calle, «Deshacer» en cada pedido (vuelve a «En
  reparto» y devuelve el stock), «Recibir rendición · $X» y, al pie, «Efectivo en la calle» y
  «Rendidos hoy» (lo `SETTLED` que el cierre de caja todavía no archivó).
- La rendición va en el riel (`panel/SettlementBody.tsx` + `panel/sections/settlement/forms/
  SettlementForm.tsx`, datos en `hooks/useSettlement.ts`). La card de comando dice «Rendición
  parcial» o «Vuelta completa». Contar: «Efectivo esperado», «Transferencias» (con la aclaración de
  que la rendición las confirma), «Efectivo recibido» con `MoneyInput` precargado con lo esperado y
  «Diferencia de rendición» con signo, en vivo. Con diferencia se pide «Qué pasó» (el backend no
  firma sin nota) y el botón pasa a «Revisar»: el paso de firma es aparte (regla 7 del admin), con
  el resumen, el aviso «La diferencia queda firmada» y «Confirmar con diferencia» en rojo. Si cuadra,
  contar ES confirmar.
- Caja prendida y sin turno: se consulta `/cash-register/current` al abrir el paso y se avisa ANTES
  de contar, con un `AlertCard` y «Abrir turno» (lleva a Caja); el botón queda deshabilitado. Si la
  caja se cierra en el medio, el 409 `CASH_SESSION_NOT_OPEN` prende el mismo aviso.
- El paso se vuelve a pedir cuando cambian las entregas del cadete (una nueva, un «Deshacer»): el
  POST manda los `orderIds` que se tenían en pantalla. Si igual llega un 409
  `SETTLEMENT_OUT_OF_DATE`, se avisa y se recarga el paso.

## Estado y próximos pasos

Backend del despacho: **completo** (`tests/delivery-state.test.js`,
`tests/delivery-runs-migration.test.js`, `tests/delivery-flow.test.js`, `tests/maps-url.test.js`).

Lo que sigue, en este orden (una fase por vez, parando al final de cada una):

1. ✅ **Personal, fase 3 — backend de «Mis envíos»** (`/me`, `tests/my-deliveries.test.js`).
2. ✅ **Personal, fase 4 — admin**: menú y páginas por `usuario.permissions`; «Personal» con
   «Equipo | Repartidores» (Cadetes se mudó desde `/dashboard/cadetes`, que redirige). En Órdenes,
   el bloque de despacho del riel solo lo ve quien tiene `despacho`.
3. ✅ **Personal, fase 5 — admin «Mis envíos»**: la pantalla del repartidor, pensada para el celular
   (ver [[Roles#Estado y próximos pasos]]).
4. ✅ **Despacho — rendición en el admin** (ver [[#Del lado del admin (repo `e-commerce-nextjs-1`, `apps/admin`)]]).
5. ✅ **Despacho — Pendientes**: las filas con el copy del
   mockup —«Pedido #N», dirección, distancia y espera, «Cobrar $X» / «Está pago»— y «Ubicar» en
   las que no tienen coordenadas (el mismo paso de «Actualizar ubicación», antes de asignar). El pie
   de la lista está siempre: «N de M · Seleccionar todos / Ninguno», «A cobrar» de lo tildado y
   «Asignar repartidor», que entra al paso «¿Quién los lleva?» con cada cadete y su estado (el mismo
   selector de «Cambiar repartidor») en vez del desplegable de antes. Los avisos de asignar («N
   pedidos pasaron a Por salir de X»), entregar y deshacer traen «Ver», que lleva a la pestaña
   adonde se fue el pedido.

Decidido (2026-09-29), pendiente de hacer como fase aparte:
- **«N para resolver» cuenta todo lo trabado**: además de lo que no se puede asignar, los pendientes
  sin ubicación y los «no estaba» que esperan reintento o reprogramación. «Para resolver» es la lista
  de cosas que tiene que hacer alguien del local, y esas dos lo son.
- **El semáforo de Órdenes no pinta rojo un pedido en reparto**: se apaga o pasa a un color neutro,
  con «En reparto · cadete». Ese rojo mandaba a mirar un pedido que nadie en el local puede apurar;
  desde que sale, el seguimiento es del despacho.

Decidido que queda así:
- «Reintentar al final» va al final de SU vuelta. Si el cadete salió con la próxima vuelta antes de
  terminar la anterior, el reintento queda antes de las paradas de la nueva. Es raro, el cadete ve
  el orden igual, y no justifica tocar el modelo de vueltas mientras la prioridad sea cerrar la app sin sumar cosas.

## Dependencias
- [[Órdenes]] — `completeOrderInTx`, `assertCanProduce`, el libro de cobros.
- [[Caja]] — `recordOrderPayments`, el turno, la etiqueta reservada `diferencia-rendicion`.
- [[Roles]] — permisos `despacho` / `repartidores` / `mis-envios`, la cuenta del repartidor.
