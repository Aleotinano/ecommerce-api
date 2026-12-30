---
tags: [servicio, dominio/roles, dominio/personal]
estado: en-curso
ultima-revision: 2026-09-28
lado: backend
---

# Roles, permisos y Personal

> [!warning] Reescrita el 2026-09-28
> Hasta acá esta nota describía un único `PATCH /users/:id` sin guardas y el `requireRole` con listas de
> roles a mano en cada router. Las dos cosas se borraron. Lo que sigue en el trabajo está en
> [[#Estado y próximos pasos]].

## Propósito

Que cada persona del local vea —y pueda llamar— solo lo suyo, y que el admin del tenant dé de alta a su
propio equipo: cajeros, encargados y repartidores. Sigue sin haber registro abierto ni mails de
invitación (el mail está apagado): el admin elige la contraseña y la entrega a mano. Ver
[[Producción sin cuentas (propuesta)]].

## Roles

Fijos, con permisos fijos: **el admin elige el rol de cada persona, no arma roles** (decisión del
usuario, 2026-09-28). Enum `Role` = `ADMIN | STAFF | CASHIER | COURIER | CUSTOMER`.

| Rol | En el panel | Permisos |
| --- | --- | --- |
| `ADMIN` | Admin | todo, salvo `mis-envios` |
| `STAFF` | Encargado | `catalogo`, `ordenes`, `despacho`, `repartidores`, `caja`, `estadisticas`, `sugerencias` |
| `CASHIER` | Cajero | `ordenes`, `caja` |
| `COURIER` | Repartidor | `mis-envios` |
| `CUSTOMER` | (cliente del storefront, no entra al panel) | — |

El usuario llamó «Despachante» al rol del repartidor: **los repartidores tienen cuenta** y ven una
sección propia con sus envíos. El Encargado conserva exactamente lo que tenía cuando las listas eran
`["ADMIN", "STAFF"]`, con una excepción: el precio y las zonas de envío (hoy `/delivery/zones`) pasaron a `configuracion`
(solo Admin) — la pantalla que lo edita ya era solo de Admin.

## El mapa de permisos es UNO

**`modules/auth/lib/permissions.js`** es la única copia: `PERMISSIONS`, `ROLE_PERMISSIONS`, `PANEL_ROLES`,
`STAFF_ROLES`, `permissionsOf`, `can`. Un permiso es una **capacidad**, no una página: `despacho` cubre
la pantalla de Despacho y los endpoints que usa, estén en `/orders` o en `/couriers`.

- **`requirePermission(...permisos)`** (`modules/auth/permission.middleware.js`) reemplaza a `requireRole`: deja
  pasar si el usuario tiene ALGUNO. **Lee rol e `isActive` de la base en cada request**, no del JWT (que
  dura 8 h): desactivar a alguien o cambiarle el rol vale en el momento. 401 `ACCOUNT_DISABLED`, 403
  `FORBIDDEN` con `details { required, role }`.
- **`GET /auth/me`** devuelve `usuario.permissions` (y el rol, leídos de la base). El panel arma su
  menú y protege sus páginas con esa lista: no hay segunda copia del mapa en el front.
- **`POST /auth/login`** devuelve también `usuario.id`, `email` y `permissions`: el panel elige a qué
  pantalla entrar sin esperar a `/auth/me` (un repartidor no tiene que ver Caja ni un frame), y
  Equipo reconoce la cuenta propia para no ofrecer cambiarse el rol.
- **Login del panel** (`UserModel.login`): entran los `PANEL_ROLES`. Una cuenta desactivada no entra
  (403 `ACCOUNT_DISABLED`), y solo lo dice con la contraseña correcta — si no, confirmaría que la
  cuenta existe.
- Los chequeos inline que quedaban (`modules/orders/orders.controller.js#getById`, `modules/catalog/products/products.controller.js#getAll`)
  usan `can(role, …)`.

## Modelo de datos

Migración `20260928120000_staff_roles`: los dos valores nuevos del enum, `User.isActive` (una cuenta se
desactiva, no se borra: la nombran cobros, aperturas de caja y entregas) y `Courier.userId` (opcional,
único, `ON DELETE SET NULL`).

La tabla `Courier` **no se funde con `User`**: de ella cuelgan las vueltas, las rendiciones y el
teléfono del wa.me, que existen tenga cuenta o no. Un repartidor sin cuenta sigue funcionando como
siempre, con el link de WhatsApp.

## Personal → Equipo (`/staff`, permiso `equipo` = solo Admin)

| Método | Ruta | Qué hace |
| --- | --- | --- |
| GET | `/staff` | Las cuentas del equipo (`STAFF_ROLES`). Los repartidores están en su página. |
| POST | `/staff` `{username, email, password, role}` | Alta, ya verificada. `role` ∈ ADMIN/STAFF/CASHIER |
| PATCH | `/staff/:id` `{role?, isActive?}` | Rol y activa/desactivada |
| POST | `/staff/:id/password` `{password}` | Contraseña nueva, que el admin entrega a mano |

Servicio: `modules/staff/staff.service.js`. Guardas:
- **Email único ENTRE TODOS los tenants** (409 `EMAIL_TAKEN`): el login del panel busca por email en
  todas las tiendas —el panel no sabe de qué tienda sos hasta que entrás—, y dos cuentas con el mismo
  email harían que una no pueda entrar nunca. `assertPanelEmailAvailable`.
- Nombre de usuario repetido en el tenant → 409 `USERNAME_TAKEN`.
- **Nadie se cambia el rol ni se desactiva a sí mismo** → 409 `CANNOT_CHANGE_SELF` (un Admin que se
  baja a Cajero por error ya no puede volver a subirse).
- **No dejar el tenant sin un Admin activo** → 409 `LAST_ADMIN`. Por HTTP no se alcanza (quien gestiona
  el equipo ES un Admin activo y no se toca a sí mismo); es la red para scripts o para el día que otro
  rol tenga `equipo`. Se prueba contra el servicio.
- La cuenta de un repartidor no se toca desde Equipo → 409 `COURIER_ACCOUNT`.

## Personal → Repartidores (`/couriers`, permiso `repartidores` = Admin y Encargado)

El CRUD de siempre, más la cuenta con la que el repartidor entra a «Mis envíos»:

| Método | Ruta | Qué hace |
| --- | --- | --- |
| POST | `/couriers/:id/access` `{email, password}` | «Darle acceso». El nombre de usuario sale de la ficha («Pau Gómez» → `pau_gomez`) |
| PATCH | `/couriers/:id/access` `{isActive}` | Prender o apagar la cuenta sin tocar la ficha |
| POST | `/couriers/:id/access/password` `{password}` | Contraseña nueva |

La ficha trae `access: { email, isActive } | null`. Dar de baja o borrar al repartidor apaga su cuenta;
al reactivarlo la cuenta NO vuelve sola. Errores: `COURIER_HAS_ACCESS`, `COURIER_NO_ACCESS`,
`COURIER_INACTIVE`, más los de Equipo. Leer la lista (`GET /couriers`) lo puede hacer también quien
tiene `despacho`: el tablero elige a quién asignarle.

## «Mis envíos» (`/me`, permiso `mis-envios` = solo Repartidor)

Lo que ve y hace el repartidor logueado, **limitado a SUS pedidos**. El router (`modules/_frozen/dispatch/my-deliveries.routes.js`) resuelve
una sola vez la ficha del cadete por `Courier.userId` = usuario del token (`CourierModel.getForUser`) y
todo lo de abajo filtra con ese id, nunca con uno que venga en el request.

| Método | Ruta | Qué hace |
| --- | --- | --- |
| GET | `/me/deliveries` | `onTheWay` (salió y falta entregar, en el orden de la vuelta), `upcoming` (`{ run, orders }` de su vuelta por salir, o `null`) y `delivered` (`{ orders, total {CASH, TRANSFER} }`: lo entregado sin rendir) |
| POST | `/me/runs/:id/depart` | Salir con su vuelta |
| POST | `/me/deliveries/:id/delivered` `{channel?}` | Entregar, con «¿Cómo pagó?» |
| DELETE | `/me/deliveries/:id/delivered` | «Deshacer», mientras el admin no lo rindió (después: 409 `ORDER_ALREADY_SETTLED`) |
| POST | `/me/deliveries/:id/failed` `{reason?}` | «No estaba» |
| POST | `/me/deliveries/:id/retry` | «Reintentar al final» (de su vuelta) |
| POST | `/me/deliveries/:id/postpone` | «Dejar para la próxima» |

- **Reusan los casos de uso del panel** (`modules/orders/use-cases/delivery.js`) con un `actor`:
  `staffActor(userId)` o `courierActor({ courierId, userId })`. El del repartidor agrega `courierId` al
  `where` (después del `FOR UPDATE`, así una reasignación que termina mientras espera ya se ve) y sella
  la entrega con `deliveredBy: "COURIER"`, `deliveredById: null` —el CHECK `Order_delivered_check` lo
  exige—: el panel muestra «Marcó Pau».
- **Lo de otro cadete o de otro tenant → 404** (`ORDER_NOT_FOUND` / `RUN_NOT_FOUND`), el mismo que algo
  que no existe: un 403 confirmaría que el pedido está ahí.
- `delivered.total` sale de `collectionOf` sobre el mismo `where` que la rendición (`unsettledWhere`):
  lo que el cadete ve que debe es lo que el admin le va a pedir.
- Cada pedido viene en una vista propia (`modules/_frozen/dispatch/my-deliveries.controller.js`): contacto, dirección, `mapsUrl`,
  `total`, `collect`, `cash {changeFor, change}` (con cuánto paga y el vuelto), los sellos del intento
  fallido y de la entrega. Sin el libro de cobros, sin blockers y sin quién del local hizo qué.
- Errores propios: cuenta sin ficha ligada → 409 `COURIER_NOT_LINKED` (en vez de una lista vacía que
  parezca «hoy no tenés nada»); ficha dada de baja → 409 `COURIER_INACTIVE`. El Admin no entra (no tiene
  `mis-envios`): 403.
- **«Deshacer» sí** (decisión del usuario, 2026-09-28): un toque de más en el celular no puede
  obligarlo a llamar al local. **Lo rendido no**: esa plata ya la firmó el admin. No hizo falta un guard
  nuevo: `undoDeliver` solo vale en `DELIVERED`, y rendida la orden es `SETTLED`. Lo rendido tampoco
  aparece en `/me/deliveries`, así que la pantalla no ofrece la opción.
- **Qué NO puede**: reasignar, actualizar ubicación, rendir ni ver la hoja de ruta del panel. Son
  decisiones del local; esas rutas le dan 403.

## Tests
- `tests/my-deliveries.test.js` — «Mis envíos»: aislamiento entre cadetes y entre tenants (lectura y
  cada acción), el sello `COURIER`, que el total coincida con la rendición, lo que no puede.
- `tests/permissions.test.js` — la matriz rol × permiso contra endpoints reales, **escrita a mano a
  propósito** (si alguien cambia el mapa o el permiso de un router, tiene que fallar); que el mapa cubra
  todo el enum; desactivación y cambio de rol en caliente; login y `/auth/me`.
- `tests/staff.test.js` — Equipo y el acceso de un repartidor.
- `tests/isolation-mutations.test.js` → bloque «equipo»: un tenant no toca cuentas de otro.

## Estado y próximos pasos

1. ✅ **Fase 1 — backend, permisos.**
2. ✅ **Fase 2 — backend, Personal** (`/staff`, `/couriers/:id/access`).
3. ✅ **Fase 3 — backend, «Mis envíos»** (`/me`). Ver [[#«Mis envíos» (`/me`, permiso `mis-envios` = solo Repartidor)]].
4. ✅ **Fase 4 — admin**: menú y páginas por `permissions`; «Personal» con «Equipo | Repartidores».
   Del lado del panel (repo `e-commerce-nextjs-1`, `apps/admin`): una sola tabla ruta → permiso
   (`layout/navigation/routeAccess.ts`) de la que salen el menú, las píldoras de sección, la guarda
   de páginas (`RouteGuard`: lo que no se puede abrir redirige a la home de la cuenta) y el título
   del header. Personal vive en `/dashboard/personal/{equipo,repartidores}`; `/dashboard/cadetes`
   redirige. Repartidores se migró al patrón de riel y ganó el bloque «Acceso» (dar, apagar,
   contraseña nueva); Equipo es módulo nuevo. Un repartidor que entra hoy ve «Tu cuenta todavía no
   tiene pantallas» (ya no: ver fase 5).
5. ✅ **Fase 5 — admin, «Mis envíos»** (mobile-first). `/dashboard/mis-envios` (permiso
   `mis-envios`; es la home del repartidor, así que entra directo ahí). Tres grupos: «En camino» (en
   el orden de la vuelta), «Por salir» con «Salí» (sale la vuelta entera) y «Para rendir» con
   «Deshacer» y el efectivo a rendir al pie. Tocar una parada abre su ficha en el riel —la hoja de
   abajo en el celular—: «Qué pasó» con botones grandes según el estado (Entregado / No estaba;
   Reintentar al final / Dejar para la próxima tras un «no estaba»), «Llegar» (Maps, Llamar, WhatsApp
   del cliente) y «Cobro» (efectivo, transferencia, con cuánto paga y el vuelto). «¿Cómo pagó?» y «No
   estaba» son los mismos pasos del panel del despacho. La lista se vuelve a pedir después de cada
   acción y al volver a la pestaña. Módulo: `components/dashboard/pages/my-deliveries/`.

Después se retoma el despacho: ver [[Despacho#Estado y próximos pasos]].

## Dependencias
- [[Usuarios y Auth]] — login, `/auth/me`, verificación de email.
- [[Despacho]] — lo que hace el repartidor desde su cuenta.
- [[Multi-tenancy]] — todo se busca con `{ id, tenantId }`.
