---
tags: [servicio, dominio/caja]
estado: estable
ultima-revision: 2026-09-05
lado: backend
---

# Caja

> [!success] Implementado (backend, 2026-07-29 / 30)
> Commits `1d283c8` (turno + movimientos etiquetados), `7c515b7` (enganche con los cobros de órdenes),
> `dd3d46b` (exportación a Excel), `5fadd1a` (cruce con estadísticas).
> Módulo: `services/cash-register/` (fachada `index.js` + `internal/` + `use-cases/`, igual que
> `services/orders/`) — `math.js` (puro), `shifts.js` (puro), `export.js`, `order-payments.js`.
> `modules/_frozen/cash-register/cash-register.controller.js`, `modules/_frozen/cash-register/cash-register.routes.js`, `modules/_frozen/cash-register/cash-register.schema.js`.
> Migraciones `20260729223044_add_cash_register`, `20260904120000_cash_register_simplify` y
> `20260905120000_cash_shift_label`.
> Operación: `node prisma/set-cash-register.js <slug> on|off`. Tests:
> `tests/cash-register-math.test.js` (sin base), `tests/cash-register.test.js`,
> `tests/cash-register-continuidad.test.js`, `tests/cash-register-orders.test.js`,
> `tests/cash-register-shifts.test.js` (sin base).

> [!note] Lo que se ajustó al usarla (2026-09-05)
> Migración `20260905120000_cash_shift_label`. Dos huecos que aparecieron con el uso: el turno no
> tenía nombre (quedaba rotulado con el `id`, que es global entre tenants) y faltaba el **total de lo
> movido** al lado del arqueo. Ver [[#El turno tiene nombre: matutino, vespertino o nocturno]] y
> [[#Los dos números del turno, que no se suman entre sí]].

> [!warning] Achicada a lo que el local usa (2026-09-04)
> Migración `20260904120000_cash_register_simplify`. Se sacaron tres cosas que nunca se usaron: el
> **horario** (`cashSchedule`) con toda la apertura/cierre automáticos, el **arqueo del saldo de
> transferencias**, y la **reapertura automática al cerrar**. La caja la abre una persona y la cierra
> una persona; se cuenta un solo saldo, el efectivo del cajón. A cambio entró el aviso de
> [[#La caja que nadie cerró]]. El contrato que cambió está en `front-md-guia/FRONTEND_CASH_REGISTER.md`.

## Propósito

Registrar el **turno de caja física** del local: con cuánto efectivo se abre, qué entró y qué salió
durante el turno, con cuánto se cierra, y **cuánta diferencia hubo** entre lo que el sistema esperaba
y lo que la persona contó a mano.

Pero no es solo el arqueo de las ventas: es **el libro de la plata del negocio**. El pago a los
empleados y el gasto en insumos del local se cargan acá, con etiqueta y destinatario, y por eso
`GET /cash-register/summary` puede contestar *"cuánto pagué de sueldos en julio"* sin que nadie lea
notas a ojo.

La caja **no es un día calendario**: es un turno explícito (apertura → cierre). Eso evita por
completo el problema de zona horaria que tiene [[Estadísticas]] para definir "hoy".

> [!important] Varios turnos por día es lo normal (confirmado con el cliente, 2026-07-30)
> El negocio opera con **mañana, tarde y noche**: se cierra un turno y se abre el siguiente, varias
> veces en el mismo día. El invariante de "un solo turno `OPEN` por tenant" es exactamente eso, no una
> limitación a un turno por día.
>
> La otra mitad de la regla, la que hacía falta para cruzar con [[Estadísticas]]: **un turno es
> indivisible y cuenta en el día en que se ABRIÓ**. El turno noche que cierra a las 2 AM sigue siendo
> "el turno noche del sábado" —así lo nombra el cliente— y sus movimientos de la madrugada entran en
> él, no en el domingo. Nada se parte por fecha.

El software **sigue sin gestionar dinero**: no verifica que la plata exista, igual que las
confirmaciones de cobro de [[Órdenes]]. Lleva la cuenta de lo que un humano declaró y muestra el
desvío. Su valor es exhibir la diferencia, no impedirla.

## Opt-in: `cashRegisterEnabled`

Flag en [[TenantConfig]], default de columna `false`. Con la caja apagada **el módulo no existe**:
los endpoints devuelven `404 CASH_REGISTER_DISABLED` (404 y no 403: no es que falten permisos) y los
cobros de órdenes no exigen turno abierto.

Es **de solo lectura para el tenant** (`READONLY_TENANT_CONFIG_FIELDS`): prendido, cobrar sin turno
abierto falla, así que apagarlo o prenderlo cambia si se puede cobrar — misma clase que las reglas de
plata de [[Perfiles de flujo de venta]].

> [!note] Desde 2026-08-20 los perfiles de tienda la traen prendida
> `cashRegisterEnabled` **es parte del perfil**: `estandar`, `contraentrega` y `produccion-por-sena`
> lo traen en `true`, y `carta` en `false`. Un tenant nuevo que vende nace con caja y con el catálogo
> de etiquetas sembrado.
>
> La aplicación es **monótona**: reaplicar un perfil solo puede prenderla, nunca apagarla — ni
> siquiera `carta`. Es lo que hace seguro tenerla en el perfil: reaplicar uno es algo que se hace
> para tocar los métodos de pago, y no puede dejar sin módulo de caja a un local con turnos abiertos.
>
> El cambio salió de encontrar a los dos primeros clientes de producción operando sin caja: el perfil
> los dejaba listos para vender, y prenderla era un segundo paso que no estaba en ningún checklist.

```bash
node prisma/set-cash-register.js              # estado de cada tenant
node prisma/set-cash-register.js acme on      # prende + siembra las etiquetas
node prisma/set-cash-register.js acme off     # apaga (no borra nada)
```

> [!warning] Prenderlo cambia la operación diaria
> Con la caja habilitada, olvidarse de abrir el turno **bloquea los cobros**. Hay que avisarle al
> cliente antes de prenderlo, no que lo descubra un sábado a la mañana.

## La abre una persona, la cierra una persona

No hay horario, no hay apertura automática y no hay cierre automático. El turno empieza cuando
alguien hace `POST /open` y termina cuando alguien hace `POST /close` declarando lo que contó.

**Por qué se sacó el automatismo (2026-09-04).** Existió un `cashSchedule` con franjas horarias que
abría el turno solo al primer cobro y cerraba el vencido "sin conteo" pasada una hora de gracia.
Nunca se configuró en ningún local: en la operación real siempre hay una persona que abre y una que
cierra. Lo que quedaba era código —188 líneas de horarios puros, más el enganche en tres lugares de
Órdenes— sosteniendo un caso que no pasa, y un `closedWithoutCount` que ensuciaba el arqueo con
turnos que nadie firmó.

**Cerrar cierra.** Antes el cierre firmaba el arqueo y volvía a abrir la caja en la misma
transacción, así que el panel decía "arqueo firmado, la caja sigue abierta" y nunca había una caja
cerrada. Ahora el cierre deja `status: CLOSED` y listo. La consecuencia buscada: mientras no haya
turno abierto, cobrar en efectivo o por transferencia devuelve `409 CASH_SESSION_NOT_OPEN` — si nadie
abrió la caja, la plata no tiene dónde anotarse, y eso es correcto (ver [[#Guard de caja abierta]]).

**La plata no se evapora entre turnos.** `POST /open` sin `openingAmount` arranca con lo que quedó en
el cajón al cerrar el turno anterior (`carryOverAmount`). Es un default, no una imposición: quien
abre lo puede corregir, y un `0` explícito arranca el cajón vacío.

### El turno tiene nombre: matutino, vespertino o nocturno

`CashRegisterSession.shift` (enum `CashShift`: `MORNING` / `AFTERNOON` / `NIGHT`). Lo **elige quien
abre la caja** —`POST /open` acepta `shift`—, y si no lo manda se toma el que corresponde a la hora.
`GET /current` devuelve `shiftSugerido` para que el panel deje el botón correcto ya marcado, también
—y sobre todo— cuando no hay caja abierta, que es cuando se pinta ese formulario.

Hace falta porque **el `id` no sirve de rótulo**: es un autoincrement global de la tabla, así que el
primer turno de un local puede salir `#487`. Y la gente no nombra los turnos por número, dice "el
turno de la tarde".

Es un enum cerrado y no texto libre: el nombre entra en reportes, y "Tarde" / "tarde" / "TARDE"
tipeados a mano no agrupan. `SHIFT_LABELS` (`modules/_frozen/cash-register/shifts.js`) es el **único** lugar
donde el enum se vuelve palabra —el Excel lo usa y la guía del front lo copia—, con un test que
verifica que cubra todo el enum leyendo `schema.prisma`.

`shift` es **nullable**: los turnos anteriores a la columna no lo tienen, y backfillearlos sería
inventar en qué franja se abrieron. El Excel de uno de esos cae a mostrar solo la fecha y la hora.

> [!important] El horario volvió, pero SOLO como rótulo (2026-09-05)
> `TenantConfig.cashShiftStarts` guarda a qué hora arranca cada turno:
> `{ "morning": "06:00", "afternoon": "13:00", "night": "20:00" }` (`null` = esos mismos defaults,
> `DEFAULT_SHIFT_STARTS`). Es media vuelta atrás sobre lo que se borró el 2026-09-04, y la mitad que
> volvió es la inofensiva: **no abre turnos, no los vence, no los cierra y no bloquea ningún cobro**.
> Un horario mal cargado como mucho sugiere el nombre equivocado, y quien abre lo corrige con un
> toque — por eso lo edita el tenant.
>
> Son tres horas de **inicio**, no tres rangos `from`/`to`. Con inicios el día queda partido en tres
> sin huecos ni solapes **posibles**: desaparece toda la validación de solapamiento que ocupaba media
> `schedule.js` (y su `CASH_SCHEDULE_OVERLAP`), y la medianoche deja de ser un caso especial. La
> franja de un momento es "el último inicio que quedó atrás", mirando en círculo: a las 02:00 el
> último inicio fue el nocturno de las 20:00 de ayer. Lo único que se rechaza es que dos turnos
> arranquen a la misma hora, porque ahí "¿en qué turno estamos?" no tiene respuesta.
>
> `modules/_frozen/cash-register/shifts.js` son ~50 líneas puras contra las 188 del `schedule.js` que se
> borró, y `parseShiftStarts` **nunca lanza**: ante un dato roto cae a los defaults en vez de tumbar
> la pantalla de caja. Lo que rechaza un horario mal formado es Zod, al escribir la config.

### La caja que nadie cerró

Lo único que el automatismo daba de valor era avisar. Eso quedó, como **aviso y no como acción**:
`GET /current` devuelve `abiertaHaceHoras` y `olvidada` en el turno abierto, y `olvidada` se prende a
partir de `STALE_SESSION_HOURS` (16 h, `modules/_frozen/cash-register/internal/constants.js`). 16 cubre la
jornada más larga sin falso positivo —abrir a las 9 y cerrar a medianoche son 15— y hace que una caja
de ayer aparezca marcada apenas alguien entra al panel a la mañana.

Se **deriva de `openedAt`**, no se escribe: no hay ningún proceso que pudiera marcarla. No bloquea
nada — a una caja olvidada se le siguen cargando movimientos con normalidad, y el panel muestra el
aviso con el botón de cerrar al lado.

> [!note] Por qué el aviso no sale por correo
> Fue lo primero que se pensó ("si se olvidó de cerrar, mandale un mail"). No se hizo, por tres
> razones que se suman:
> 1. **El proyecto no tiene scheduler** (ni `node-cron` ni `setInterval` — ver [[App]]). Un aviso por
>    correo necesita algo que corra sin request entrante: sería un script en `scripts/` colgado del
>    cron del host, como `backup-db.sh`.
> 2. **Prender SMTP tiene un efecto colateral peligroso**: `modules/auth/users.service.js` calcula
>    `autoVerify = !isSmtpConfigured()`, así que configurar el correo apaga la verificación
>    automática de email. Con credenciales a medias —host y puerto puestos, contraseña mal— nadie
>    puede registrarse ni loguearse, y el error queda solo en el log. Ver [[Mailer]].
> 3. **No hay a quién mandárselo**: `TenantConfig.contactEmail` es el dato **público** de contacto de
>    la tienda, no un canal operativo del dueño.
>
> El aviso in-app se ve exactamente cuando la persona está por operar, que es cuando puede actuar. Si
> algún día hace falta el correo, el script se agrega sin tocar nada de esto: leer las sesiones
> `OPEN` con `openedAt` viejo es una query.

## Modelo de datos

Tres modelos, tres enums (`prisma/schema.prisma`).

### `CashRegisterSession` — el turno

`openingAmount` + `openedById`/`openedAt`/`openingNote`; los tres campos de cierre nullables
(`closedById`/`closedAt`/`closingNote`); el reparto del efectivo contado (`withdrawnCashAmount` /
`pettyCashAmount`); y los **snapshots del arqueo calculados al cerrar**: `countedCashAmount`,
`expectedCashAmount`, `cashDifference`, `transferTotal`. Esos cuatro **no se recalculan nunca** (mismo criterio que
`Order.depositAmount` y el precio de `OrderItem`): si mañana se corrige un movimiento viejo, el
arqueo de ayer tiene que seguir diciendo lo que dijo cuando se firmó. Hay un test que lo verifica
metiendo una fila a mano en un turno cerrado.

### Los dos números del turno, que no se suman entre sí

`totals` (de `GET /current`, del cierre y del detalle) contesta **dos preguntas distintas**, y
pegarlas fue el bug que se arregló el 2026-09-05: el panel mostraba `expectedCashAmount` —que
incluye el fondo de apertura— al lado de `transferTotal` —que no lo incluye—, sin ningún total.

| Qué es | Campos | Incluye la apertura |
| --- | --- | --- |
| **Cuánto se movió** — la actividad del turno | `cashNet`, `transferTotal`, `movedTotal` | **No.** Esa plata ya estaba en el cajón |
| **El arqueo del cajón** — lo que hay que contar | `expectedCashAmount` → `countedCashAmount` → `cashDifference` | Sí: esperado = apertura + `cashNet` |

En un turno CERRADO los dos salen del snapshot y no se recalculan: `cashNet` se **deriva**
(`esperado − apertura`), que es exactamente lo que se movió, en vez de volver a sumar los
movimientos —que desharía la firma del arqueo—. Ver `snapshotTotals` en `use-cases/session.js`.

### `CashMovement` — el movimiento

`type` (ver enum abajo), `channel` (**se reusa `PaymentChannel`**, no un enum propio, para que copiar
una fila del libro de cobros sea directo), `amount` siempre positivo, y:

- `categoryId` — la etiqueta. Obligatoria en los manuales, y en los `ORDER_*` la **reservada** que
  corresponda (`venta` / `devolucion`, ver abajo). En los manuales, **`type` no lo elige quien carga
  el movimiento: lo deriva `addMovement` de `category.applies`** (los dos comparten los mismos
  valores). No se pide en el request — un `type` que igual venga en el body se descarta (Zod
  `strip`), así que un `ORDER_*` inventado por HTTP es imposible por construcción.
- `payee` — a quién se le pagó, texto libre ("Juan", "Panadería López"). Libre a propósito: el
  repartidor al que se le paga el día no es un `User` del sistema.
- `orderId` — **sin FK**, mismo criterio que `UserAddress`↔`Order` en [[Direcciones]]: el movimiento
  es un hecho histórico de caja y no puede depender de que la orden siga existiendo.
- `orderPaymentId` — **`@unique`**, la pieza que hace imposible anotar el mismo cobro dos veces (ver
  [[#Enganche con los cobros de Órdenes]]). Postgres admite varios `NULL` en un índice único, así que
  los movimientos manuales no se estorban.

> [!note] Del movimiento al comprobante (2026-07-30)
> Los comprobantes de transferencia de [[Órdenes]] (`OrderReceipt`) cuelgan de la fila del libro de
> cobros, así que desde un movimiento de caja se llega al archivo que se miró para dar esa plata por
> cobrada: `CashMovement.orderPaymentId` → `OrderPayment` → `OrderReceipt.orderPaymentId`. **Caja no
> cambió en nada** para que esto funcione — ni una columna.
>
> Sigue sin cambiar después de [[Cloudinary por tenant]] (mismo día): caja no toca `lib/storage/` ni
> Cloudinary por ningún lado. Pero si algún día se expone "ver el comprobante desde el movimiento",
> **ese link no se arma acá**: la URL se emite firmada, con vencimiento, y contra la cuenta de
> Cloudinary donde el archivo está de verdad (`OrderReceipt.cloudName`, que puede ser la de la
> plataforma o la del cliente). El único camino es `toPublicReceipt` de `modules/orders/order-receipts.service.js`,
> que además es **async**. Concatenar una URL a mano da un 404, y persistirla volvería el archivo
> legible para siempre — que es justo lo que ese diseño evita.

### `CashCategory` — el catálogo de etiquetas del tenant

Mismo patrón que `TenantAttribute` ([[Variantes]]): el tenant define su propia taxonomía. `key` (slug
estable, **no editable**), `label` (display, editable), `applies` (`INCOME`/`EXPENSE`), `position`,
`isActive`, `@@unique([tenantId, key])`.

**Las etiquetas sí las edita el tenant**: son su taxonomía, no una regla de plata — no cambian cuándo
se produce una orden ni cuánta plata se exige. El CRUD pide `ADMIN`; operar el turno, `ADMIN`/`STAFF`.
`applies` es solo una pista para que el picker del panel filtre por dirección: el backend acepta
cualquier etiqueta del tenant en cualquier movimiento manual.

Kit de arranque (`DEFAULT_CASH_CATEGORIES`, sembrado al habilitar la caja para que nadie vea una
pantalla vacía): `sueldos`, `insumos`, `proveedores`, `servicios`, `retiro`, `aporte-cambio`,
`apertura`.

> [!important] Etiquetas reservadas del sistema (2026-07-30)
> `venta` (INCOME) y `devolucion` (EXPENSE), en `SYSTEM_CASH_CATEGORIES` y marcadas con
> `isSystem: true`. Las escribe el enganche con el libro de cobros, no una persona, y existen para que
> **el eje de etiquetas cubra el 100% de la plata**: antes los movimientos de orden entraban sin
> etiqueta, así que `Σ byCategory` no coincidía con el neto y el resumen tenía dos tablas que no
> cerraban entre sí. Ahora sí cierra.
>
> Son **dos** (una `INCOME`, una `EXPENSE`) para que el reporte diga "Venta 850.000 / Devolución
> −2.000" en vez de un neto de 848.000, donde la devolución desaparece.
>
> Qué se puede y qué no: **se pueden renombrar** (el `label` es texto visible y cada rubro le dice
> distinto — "Venta", "Ingreso por pedidos", "Mostrador"), pero **no se borran, no se desactivan y no
> se les cambia `applies`** (`CASH_CATEGORY_RESERVED`, 400): si alguien pudiera, el próximo cobro de
> una orden quedaría archivado como gasto o fallaría. Tampoco se pueden elegir en un movimiento
> manual: "Venta" significa exactamente "cobro de una orden", y si se pudiera cargar a mano la cifra
> de ventas dejaría de tener una orden detrás y el cruce facturado-vs-cobrado de [[Estadísticas]]
> empezaría a mentir.
>
> `ensureSystemCategories` las crea con `upsert` y es self-healing: un tenant que habilitó la caja
> antes de que existieran las recibe la primera vez que cobra, sin que nadie corra nada.

### Enums

```prisma
enum CashSessionStatus { OPEN CLOSED }

// El signo NO se guarda: lo deriva CASH_MOVEMENT_SIGN y `amount` es SIEMPRE positivo.
enum CashMovementType {
  ORDER_DEPOSIT // seña cobrada de una orden        → +
  ORDER_PAYMENT // cobro de una orden               → +
  ORDER_REFUND  // devolución al cliente            → −
  INCOME        // ingreso manual                   → +
  EXPENSE       // egreso manual (sueldo, insumos)  → −
}

// "Sueldos" no es un ingreso jamás.
enum CashCategoryApplies { INCOME EXPENSE }
```

> [!note] Por qué `CashMovementType` no se reemplazó por `OrderPaymentKind`
> La revisión de la propuesta (07-29) proponía borrarlo y reusar el enum del libro de cobros. No
> cierra: una columna no puede tener dos enums, y la caja necesita además sus dos tipos propios, los
> manuales. Sí se borró `CashMovementMethod`: ahí `PaymentChannel` alcanza.

## El cajón arrastra, y el cierre lo parte en dos

La caja **no arranca de cero todos los días** y el local tampoco.

### El cierre parte el efectivo contado en dos

Lo que **se retira** (caja grande) y lo que **queda** en el cajón (caja chica):
`pettyCashAmount = countedCashAmount − withdrawnCashAmount`. En el local real la plata se lleva
todos los días y queda un fondo para arrancar; sin esta partición, la caja de mañana amanecía con
plata que ya no estaba.

La caja chica es un valor **derivado y guardado igual**: es lo que propone la apertura siguiente, y
recalcularla mañana a partir de un arqueo firmado sería recalcular un snapshot. Sin retiro declarado
los dos números coinciden. Los dos quedan en `null` en un turno abierto.

### La apertura siguiente toma lo que quedó

`carryOverAmount` lee el último turno cerrado del tenant:
`pettyCashAmount ?? countedCashAmount ?? expectedCashAmount ?? 0` — la cascada cubre a los turnos
anteriores a estas columnas. Ese número es el **default** de `POST /open`, no un valor impuesto:
quien abre puede declarar otro, y un `0` explícito arranca vacío.

### Las transferencias se informan, no se arquean

`transferTotal` es el **neto que se movió por transferencia** durante el turno, y eso es todo lo que
la caja dice del banco: no hay saldo continuo, ni esperado, ni contado, ni diferencia.

Existió un segundo arqueo completo para el banco (2026-08-03 → 2026-09-04) y no lo usó nadie: nadie
chequea el extracto al cerrar el turno. Contar lo que no está en el cajón nunca fue el trabajo de
esta pantalla. El dato de flujo se queda porque sale gratis de sumar los movimientos y contesta
"cuánto entró por transferencia hoy".

### El saldo de apertura admite negativos

Zod **sigue rechazando** una apertura negativa en `POST /open`, que es por donde entra una
persona. Lo que se sacó es el CHECK de no-negatividad, porque bloqueaba el **arrastre**, que es un
valor derivado: un turno que termina con el esperado en negativo —los egresos superaron lo que
entró, o sea que falta registrar un ingreso— tiene que arrancar el siguiente con ese número.
Forzarlo a 0 es inventar plata y borrar justo el desvío que la caja existe para mostrar. El aviso de
`expectedNegative` lo sigue señalando en el panel hasta que alguien cargue el ingreso que falta.

## Invariantes

1. **Un solo turno `OPEN` por tenant.** Garantizado por el índice único **parcial**
   `CashRegisterSession_tenant_open_key`, no solo por un `findFirst` previo — dos requests
   concurrentes de "abrir caja" dejarían el arqueo sin sentido. El `findFirst` da el error lindo en
   el caso normal (`CASH_SESSION_ALREADY_OPEN`, 409) y el catch del `P2002` cubre la carrera.
2. **`amount` siempre positivo** (`CHECK amount > 0`). El signo lo aporta `CASH_MOVEMENT_SIGN`, en un
   único lugar, y hay un test que verifica que el mapa cubra **todo** el enum leyendo
   `schema.prisma`: agregar un tipo sin decidir su signo es el error que no se puede permitir acá.
   `signedAmount` **lanza** con un tipo desconocido en vez de asumir que suma (más estricto que
   `PAYMENT_SIGN[kind] ?? 1` en [[Órdenes]], a propósito: allá un signo raro desvía un
   `paymentStatus` que se recalcula, acá falsea plata contada).
3. **Solo `channel: CASH` entra al arqueo del cajón.** El efectivo esperado es
   `openingAmount + Σ(signo × amount)` sobre los movimientos en efectivo. Las transferencias no
   están en el cajón, así que meterlas ahí haría que la diferencia mienta siempre: llevan su
   **propio saldo y su propio arqueo, opcional** (ver "Dos saldos, caja chica y arrastre"). Son dos
   arqueos separados, no uno con dos monedas.
4. **`GATEWAY` no puede entrar** (`CHECK channel <> 'GATEWAY'`). MercadoPago no pasa por el cajón.
5. **Un turno cerrado es inmutable**: no acepta movimientos ni se reabre. Un error se corrige con un
   movimiento manual en el turno siguiente, con nota — igual que en una caja real. Vale también para
   los cerrados sin conteo: no se "completan" después.
6. **Los movimientos caen siempre en el turno abierto al crearse**: no hay parámetro de sesión en
   ninguna escritura, así que no se puede backdatear a un turno ya arqueado.
7. **Una etiqueta con movimientos no se borra** (`CASH_CATEGORY_IN_USE`, 409): se desactiva. Un
   movimiento de hace tres meses tiene que seguir diciendo qué era. La FK es `Restrict`, así que
   además la base lo impediría.
8. **La etiqueta DECIDE la dirección del movimiento**: `type = category.applies` en `addMovement`,
   y `type` no se pide por HTTP. No hace falta validar que coincidan porque no hay dos fuentes que
   puedan discrepar — un ingreso archivado bajo "Sueldos" es imposible por construcción, no por un
   chequeo.
9. **Todo redondeo pasa por `roundMoney`** (`shared/domain/price.js`). Ver [[#Riesgos]] sobre `Float`.

## Enganche con los cobros de [[Órdenes]]

**Un movimiento de caja por cada fila del libro de cobros que no sea `GATEWAY`.** No hay fórmula que
mantener: el monto y la vía ya vienen resueltos en la fila. Esto era "la parte delicada" de la
propuesta original —con una fórmula de pendiente-por-método que se rompía con `paymentMethod: null` y
cobraba de más cuando la transferencia era solo la seña— y el libro de cobros la borró entera.

| Fila del libro (`OrderPayment.kind`) | Movimiento |
| --- | --- |
| `DEPOSIT` | `ORDER_DEPOSIT` (+) |
| `PAYMENT` | `ORDER_PAYMENT` (+) |
| `REFUND` | `ORDER_REFUND` (−) |

`recordOrderPayments(tx, …)` recibe el `tx` del caller y **no abre transacción propia**: el cobro y
su impacto en el arqueo entran o no entran juntos. Cuelga de los **dos** caminos que escriben en el
libro:

1. `applyPayments` — el embudo de `confirmDeposit`/`confirmTransfer`/`confirmPayment`/
   `registerPayment` (y por ahí entra también el webhook de [[MercadoPago]], que se filtra por
   `GATEWAY`).
2. La liquidación de `updateOrderStatus` — el **"entregar es cobrar"**.

Colgarlo solo del primero era el error obvio: el efectivo del mostrador no tiene ninguna
confirmación previa, así que nunca llegaría al arqueo.

Los dos pasan de `createMany` a **`createManyAndReturn`** porque la caja necesita el `id` de cada
fila. Con eso, `orderPaymentId @unique` + `skipDuplicates` dan **idempotencia estructural**: reanotar
un cobro no lo duplica en el arqueo, ni con dos requests simultáneos.

### Guard de caja abierta

Con `cashRegisterEnabled: true`, confirmar un cobro en efectivo o por transferencia **sin turno
abierto falla** con `CASH_SESSION_NOT_OPEN` (409). Es el punto operativo más importante del módulo:
si el cobro pudiera registrarse fuera de un turno, el arqueo del día quedaría siempre mal y nadie
sabría por qué.

Y como corre dentro de la transacción del caller, **la orden queda sin el cobro sellado** — hay un
test que lo verifica: `paymentStatus` sigue en `PENDING`, `paymentConfirmedAt` en `null` y el libro
vacío. La alternativa (sellar el cobro y fallar la caja) dejaría una orden cobrada con plata que no
está en ningún arqueo.

Dos cosas que **no** disparan el guard, a propósito:

- **Completar una orden ya cobrada**: la liquidación sale vacía, no hay plata nueva que anotar.
- **MercadoPago**: `channel: GATEWAY` se filtra antes de mirar el turno.

El flag se lee con un `findUnique` directo y **no** por el cache de `TenantConfigModel.get` (TTL
600 s): de este flag depende un guard, y una lectura vieja significaría saltearlo.

## Cerrar el turno cierra el día de las órdenes (2026-08-01)

El turno pasó a ser también la definición de **"hoy"** para el tablero de [[Órdenes]]: al cerrar, las
órdenes terminales (entregadas y canceladas) se **archivan** —salen del tablero, no de la base— y
quedan colgadas de este turno. Las que siguen abiertas no se tocan y pasan al turno siguiente.

Por qué acá y no con un corte de medianoche: el turno ya existe precisamente para no tener que
definir "hoy" peleándose con las zonas horarias. Un segundo concepto de día habría sido una segunda
definición de lo mismo, peor. La contracara es que el archivado **es una función de la caja**: un
tenant con `cashRegisterEnabled: false` no archiva nada y su tablero se comporta como siempre.

- `close` llama a `archiveTerminalOrders` (`modules/orders/lib/archive.js`) **dentro de su
  transacción**, con el `closedAt` del turno como sello: si el archivado falla, el turno no puede
  quedar cerrado con sus órdenes todavía dando vueltas en el tablero.
- `GET /:id` devuelve `orders`: las que ese turno archivó. **Es el historial de órdenes** —"las del
  martes" es "el turno del martes"—, y por eso Órdenes no tiene pantalla de historial propia. Salen
  por `Order.cashSessionId` y no por `CashMovement.orderId`: el movimiento existe solo si hubo un
  cobro por el cajón, así que una cancelada o una de MercadoPago se caerían de la lista.
- Con el turno abierto, `GET /current` y `GET /:id` traen `ordersToClose`
  (`{ toArchive, staysOpen, unpaid }`): lo que se va a llevar el cierre, para mostrarlo **antes** de
  firmar. Las entregadas sin terminar de cobrar se archivan igual — se avisan, no se retienen.
- `POST /close` devuelve `archivedOrders` con el conteo.

> [!warning] El tablero se limpia cuando alguien cierra la caja
> Hasta 2026-09-04, `getStatusCounts` de Órdenes disparaba el cierre automático del turno vencido, así
> que el tablero se limpiaba solo aunque nadie entrara a Caja. Con el automatismo afuera, **archivar
> es una consecuencia de cerrar el turno a mano**, y nada más. Para un tenant con la caja apagada no
> cambia nada: ahí nunca se archivó.

## Endpoints — `/cash-register` (backoffice)

Montado en [app.js](app.js). Todos con `verifyToken`; `ADMIN`/`STAFF` para operar y `ADMIN` para
configurar el catálogo. Con el flag apagado, todos responden 404 `CASH_REGISTER_DISABLED`.

| Método | Ruta | Qué hace | Rol |
| --- | --- | --- | --- |
| GET | `/current` | `{ session, shiftSugerido }`. El turno abierto con movimientos, totales **en vivo** y `abiertaHaceHoras`/`olvidada`. `session: null` + **200** si no hay ninguno: "no hay caja abierta" es un estado normal que el panel tiene que pintar, con el botón de abrir. `shiftSugerido` viaja **siempre**, con o sin caja abierta | ADMIN, STAFF |
| POST | `/open` | `{ openingAmount?, shift?, note? }`. Los dos son **opcionales**: sin monto arranca con lo que quedó en el cajón al cerrar el turno anterior (un `0` explícito sí arranca vacío), y sin `shift` toma el que corresponde a la hora | ADMIN, STAFF |
| POST | `/close` | `{ countedCashAmount, withdrawnCashAmount?, note? }` → devuelve el arqueo firmado. Sin retiro declarado no se retira nada y queda todo en el cajón. **Cerrar deja la caja cerrada**: hasta que alguien la abra, los cobros en efectivo se rechazan | ADMIN, STAFF |
| POST | `/movements` | `{ channel, amount, categoryId, payee?, note? }` — `type` no se pide, lo da `category.applies` | ADMIN, STAFF |
| GET | `/summary` | Totales por etiqueta, tipo y vía en un rango (`from`, `to`), cruzando turnos | ADMIN, STAFF |
| GET | `/categories` | Catálogo (`includeInactive=true` para ver las desactivadas) | ADMIN, STAFF |
| POST | `/categories` | `{ key, label, applies?, position? }` | ADMIN |
| PATCH | `/categories/:id` | `label`/`applies`/`position`/`isActive`. `key` no se edita | ADMIN |
| DELETE | `/categories/:id` | Solo si no tiene movimientos | ADMIN |
| GET | `/` | Historial de turnos (`from`, `to`, `limit` ≤ 100, `offset`) | ADMIN, STAFF |
| GET | `/:id` | Detalle con movimientos. Abierto → totales en vivo; cerrado → el snapshot | ADMIN, STAFF |
| GET | `/:id/export` | El turno en **Excel** (`.xlsx`, 3 hojas) — ver [[#Exportación a Excel]] | ADMIN, STAFF |
| GET | `/export` | El **período** en Excel (`from`, `to`): todos los turnos del rango con su detalle | ADMIN, STAFF |

> Las rutas de nombre fijo se declaran **antes** de `/:id`, o `validateId` rechaza
> `current`/`summary`/`categories` con un 400.
>
> Nombre en inglés (`/cash-register`) para mantener la superficie HTTP como el resto (`/orders`,
> `/promos`, `/stats`), aunque el dominio se llame "caja" con el cliente y en esta doc.

### Códigos de error

| Código | HTTP | Cuándo |
| --- | --- | --- |
| `CASH_REGISTER_DISABLED` | 404 | El tenant no tiene la caja habilitada |
| `CASH_SESSION_ALREADY_OPEN` | 409 | Ya hay un turno abierto |
| `CASH_SESSION_NOT_OPEN` | 409 | No hay turno abierto (al cerrar, al mover plata, o al cobrar una orden). Con la caja manual es también el "todavía nadie abrió" de la mañana: el panel lo pinta con el botón de abrir, no como una falla |
| `CASH_SESSION_NOT_FOUND` | 404 | Turno inexistente o de otro tenant |
| `CASH_CATEGORY_NOT_FOUND` | 404 | Etiqueta inexistente o de otro tenant |
| `CASH_CATEGORY_INACTIVE` | 409 | Etiqueta desactivada |
| `CASH_CATEGORY_DUPLICATE` | 409 | `key` repetida en el tenant |
| `CASH_CATEGORY_IN_USE` | 409 | Se quiso borrar una etiqueta con movimientos |
| `CASH_CATEGORY_RESERVED` | 400 | Se quiso usar, borrar, desactivar o dar vuelta una etiqueta del sistema, o crear una con su clave |
| `CASH_WITHDRAWAL_EXCEEDS_COUNT` | 409 | El retiro del cierre supera lo que se contó |
| `CASH_MOVEMENT_TYPE_UNKNOWN` | 500 | Tipo sin signo en `CASH_MOVEMENT_SIGN` (bug, no operación) |

## Exportación a Excel

`GET /cash-register/:id/export` → `.xlsx` con tres hojas
(`modules/_frozen/cash-register/export.js`, `exceljs@4.4.0`):

| Hoja | Qué tiene |
| --- | --- |
| **Turno** | Encabezado con el nombre de la tienda, quién abrió/cerró (por **nombre**, no por id), montos, el arqueo del cajón con la diferencia en rojo o verde, el reparto (retirado / caja chica) y lo que se movió por transferencia. Un turno abierto muestra el esperado en vivo y ningún arqueo |
| **Movimientos** | Una fila por movimiento con fecha, tipo y vía en castellano, etiqueta, destinatario, monto **con signo**, orden, nota y quién lo cargó. Con autofiltro y fila de encabezado congelada |
| **Resumen** | Totales por etiqueta (ordenados de mayor egreso a menor) y por tipo, más el recordatorio de que al arqueo solo entra el efectivo |

Reemplaza al "resumen imprimible" que estaba planeado en la Fase 3: un `.xlsx` se imprime igual y
además se puede sumar aparte, que es lo que hace un contador. El módulo **no toca la base** —recibe el
turno ya cargado— y toda la aritmética viene de `cash-register/math.js`, así que la planilla no puede
decir un número distinto al de la API (hay un test que lee el archivo generado y compara).

> [!warning] Las fechas de Excel son hora de pared, sin zona
> Postgres guarda UTC y una celda de fecha de Excel no tiene timezone: escribir el `Date` crudo hacía
> que un turno abierto a las 19:44 se imprimiera **"22:44"**, que en un arqueo del día es un dato
> equivocado. `toWallClock` lo corrige al huso del **servidor**, que es donde opera el negocio. No hay
> timezone por tenant en el modelo todavía —el mismo agujero que tiene [[Estadísticas]] para definir
> "hoy"—; cuando exista, entra por esa función. Hay un test que falla si el shift se pierde.

### El período entero

`GET /cash-register/export?from=&to=` — la misma idea para un rango: una hoja con **un renglón por
turno** (apertura, cierre, quién, esperado, contado, diferencia, retiro y caja chica), una con
**todos los movimientos** del período, y una de totales. Es "mandame el Excel de julio", que antes
exigía bajar turno por turno.

> [!warning] Un `YYYY-MM-DD` es un día, no un instante
> `z.coerce.date()` parsea `"2026-07-01"` como medianoche **UTC**: con el server en UTC−3 el archivo de
> julio arrancaba el 30 de junio a las 21:00 y —peor— `to=2026-07-31` dejaba afuera casi todo el 31.
> `dayBoundary` ancla el `from` al **arranque del día local** y el `to` al **final**; una fecha con
> hora explícita se respeta tal cual. Vive en `shared/schemas/date.schema.js` desde que la planilla de
> [[Órdenes]] necesitó exactamente lo mismo (2026-08-01): el bug de la medianoche UTC se arregla una
> vez o se repite en cada export. Lo mismo con el nombre del
> archivo: `isoDay` usa el día local, porque con `toISOString()` un turno abierto a las 22:00 se
> llamaba con la fecha de mañana. Hay tests de las dos cosas.

El nombre del archivo (`caja-turno-7-2026-07-29.xlsx`, `caja-2026-07-01_2026-07-31.xlsx`) viaja en
`Content-Disposition`, expuesto con `Access-Control-Expose-Headers` para que un `fetch` + blob del
panel pueda leerlo.

## Cómo se ve un turno

Walkthrough real contra dev (tenant `acme`), el mismo que se corrió al implementarlo:

```
abrir con 5000
  → EXPENSE  CASH 2000  etiqueta: sueldos   payee: Juan
  → EXPENSE  CASH  500  etiqueta: insumos
  → ORDER_PAYMENT CASH 14990  (orden #46 completada en efectivo, automático)
GET /current  → esperado 17490
cerrar contando 17400  → diferencia −90
GET /summary  → byType { ORDER_PAYMENT: 14990, EXPENSE: −2500 }
                byCategory { sueldos: −2000 (1), insumos: −500 (1) }
```

## Dependencias

- **`exceljs`** (4.4.0) — única dependencia externa del módulo, y solo la usa
  `cash-register/export.js`. Se eligió sobre `xlsx`/SheetJS porque la versión de SheetJS publicada en
  npm está congelada y con CVEs (la mantenida se distribuye fuera del registry).
- [[Órdenes]] — origen de los movimientos automáticos, vía el libro de cobros. La caja le agrega el
  guard de turno abierto y el `createManyAndReturn`; el motor de estados no se tocó.
- [[TenantConfig]] — flag `cashRegisterEnabled` (bloque de "lo configuramos nosotros").
- [[Perfiles de flujo de venta]] — misma clase de campo, pero la caja **no** entra en los perfiles.
- [[Roles]] — `ADMIN`/`STAFF` para operar, `ADMIN` para el catálogo.
- [[Multi-tenancy]] — scoping por `tenantId` a mano en cada query, como el resto de los servicios.
- [[Estadísticas]] — sin dependencia hoy; posible cruce en la Fase 3.
- [[MercadoPago]] — se ignora explícitamente (`GATEWAY`).

## Deuda técnica / cosas raras

Etiquetas por tipo de acción — ver convención en [[App]].

- `[riesgo]` **`Float` para dinero.** Todo el repo lo usa (`Order.total`, `OrderItem.price`,
  `depositAmount`) y este módulo lo respeta por consistencia, pero la caja es el primer lugar donde
  el error de redondeo se vuelve **visible para el cliente**: una diferencia de $0,01 en un arqueo
  genera una llamada. Mitigado con `roundMoney` en todo cálculo y comparación (hay un test de
  `0.1 + 0.2`); la mitigación real es migrar el dinero a `Decimal`, que es transversal y merece su
  propia decisión.
- `[nota]` **El arqueo no cuenta billetes por denominación.** Se declara un total. Si el cliente
  pide planilla de conteo, es un campo `Json` más, no un rediseño.
- `[nota]` **El CHECK del cierre quedó `NOT VALID`.** La migración
  `20260904120000_cash_register_simplify` recrea `CashRegisterSession_close_complete_check` sin
  validarlo contra el pasado: los turnos que el sistema cerró sin conteo tienen `countedCashAmount`
  en `null` y son historia legítima. La regla vale para todo lo que se escriba de acá en más;
  backfillear un conteo habría sido inventar plata contada.
- `[nota]` **Cancelar una orden ya cobrada no genera un `ORDER_REFUND` automático.** El enum lo
  contempla, pero engancharlo a `updateOrderStatus → CANCELLED` significaría que **cancelar puede
  fallar por no haber caja abierta**. Se carga como movimiento manual y se revisa con uso real.
- `[nota]` **`getSummary` no pagina.** Es `groupBy`, así que devuelve tantas filas como etiquetas
  tenga el tenant — acotado por diseño. El historial de turnos sí pagina (`limit` ≤ 100).
- `[riesgo]` **Nada impide un egreso mayor al efectivo del turno**, y el `expectedCashAmount` puede
  quedar **negativo** (apareció armando los fixtures de `tests/stats-cash.test.js`). En un cajón real
  es imposible, pero **bloquearlo sería peor**: el caso legítimo es que el dueño pague un insumo de su
  bolsillo y se olvide de registrar el `INCOME`. Se **avisa**, no se impide: `buildArqueo` devuelve
  `expectedNegative` (`isExpectedNegative`; cero no cuenta, una caja vacía cuadra) y viaja en el
  `totals` de `GET /current`, del cierre y del detalle — en un turno cerrado se deriva del snapshot,
  así que **no es una columna**. El panel lo pinta como advertencia en la pantalla de caja, en la
  ficha del turno, en el formulario de cierre y en el historial, y **el cierre sigue habilitado**. El
  escenario sigue siendo posible; lo que cambió es que ahora se ve.

## Preguntas abiertas / mejoras candidatas

> [!info] La entidad "Día" se descartó (2026-09-04)
> Existió una propuesta de agregar una entidad **Día** con hora de corte configurable, para agrupar
> los turnos de una misma jornada. Se descartó junto con el horario: es un segundo concepto de "hoy"
> encima del turno, que existe justamente para no tener que definir "hoy". Si el rótulo "Caja del
> día" miente cuando hay tres turnos, lo que se arregla es el rótulo.

- **Cierre "a ciegas".** Algunos negocios prefieren que quien cierra no vea el esperado antes de
  contar (evita que "ajuste" el conteo). Hoy `/current` lo muestra. Si el cliente lo pide, es un flag
  más, no un rediseño.
- **¿El arqueo debería poder firmarse con una diferencia grande sin fricción?** Hoy cerrar con
  −50 000 es tan fácil como cerrar en cero. Un umbral que exija nota sería barato y probablemente
  útil.
- **¿`payee` merece convertirse en catálogo?** Si aparecen 8 empleados fijos, el texto libre empieza
  a tener typos y el reporte por persona se degrada. La salida natural es el mismo patrón de
  `CashCategory`, pero no vale la pena antes de ver uso real.
- **El aviso de caja olvidada, ¿tiene que salir del panel?** Hoy solo se ve entrando (ver
  [[#La caja que nadie cerró]]). Un correo o un WhatsApp al dueño exige un script en el cron del
  host, prender SMTP —con lo que eso arrastra— y un canal operativo del tenant que hoy no existe.
  Cuando aparezca un local que de verdad se olvide seguido, se hace con esos tres pasos.

## Fuera de alcance

De la **Fase 3 (reportes)** ya salieron tres cosas: la exportación a Excel del turno (arriba), las
diferencias de arqueo acumuladas y el **cruce con [[Estadísticas]]** — el dashboard ahora muestra
facturado vs cobrado, por qué vía entró la plata, y los egresos del local con un resultado
aproximado. Ver [[Estadísticas]] → "Cobranzas y caja".

La **Fase 3 quedó cerrada** con la exportación por período (arriba). Queda pendiente, y ya no es de
este módulo: el **costo de mercadería** — sin él,
`resultadoAproximado` responde "¿me quedó plata?" pero no "¿gano dinero?".
>
> Ojo con el malentendido, que ya apareció una vez: **la plata de la mercadería SÍ está en la caja** si
> se carga como egreso (para eso están "Insumos" y "Proveedores"). Lo que falta no es el gasto, es la
> **atribución**: el egreso pesa el día que se compró (no el día que se vendió) y no está pegado a
> ningún producto, así que de la caja no puede salir margen por producto ni por combo. Eso pide un
> costo por variante y, sobre todo, que alguien lo mantenga cuando sube la harina — un margen que
> nadie actualiza es peor que no tener margen.

Tampoco: un módulo de **liquidación de sueldos** (empleados, períodos, recibos). La caja registra el
egreso con su etiqueta y su destinatario, que es lo que se pidió; una nómina es otro dominio y merece
su propia decisión.
