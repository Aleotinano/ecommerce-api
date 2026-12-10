---
lado: backend
inicio: 2026-12-01
---

# Revisión de modelos, tabla por tabla

> Para qué: retomar el hilo del modelo de datos antes de seguir con la semana 2 de
> [AUDIT.md](AUDIT.md). Una ficha por tabla del MVP, en orden de dependencia. **Durante
> la revisión no se arregla nada**: cada ficha termina en propuestas, y lo que se decida
> hacer pasa a ser una tarea chica con su test.
>
> **Evidencia.** [V] = verificado corriendo algo (grep contra backend y front, tests,
> requests). [L] = leído en el código, no ejecutado. El front se revisó en
> `d:/mocks/e-commerce-nextjs/e-commerce-nextjs-1/apps/{admin,storefront}`.
>
> **Fuera de alcance** (congelado o fuera del MVP, sin revisión profunda): caja
> (`CashRegisterSession`, `CashMovement`, `CashCategory`), delivery (`DeliveryTier`,
> `Courier`, `DeliveryRun`, `CourierSettlement`), `AccountMovement`, `ContentSuggestion`,
> `SuggestionImage`, `TenantPageSpec`.

## Orden

| # | Tablas | Estado |
|---|---|---|
| 1 | `Tenant`, `TenantConfig` | ✅ revisada |
| 2 | `User`, `UserAddress` | pendiente |
| 3 | `Categories` | pendiente |
| 4 | `Product`, `ProductVariant`, `TenantAttribute` | pendiente |
| 5 | `ComboAllowedProduct`, `ComboAllowedCategory`, `Promo`, `DiscountTier`, `DiscountProduct` | pendiente |
| 6 | `Cart`, `CartItem` | pendiente |
| 7 | `Order`, `OrderItem`, `OrderPayment`, `OrderStatusHistory`, `OrderReceipt` | pendiente |

---

## 1. `Tenant` y `TenantConfig`

### Qué son

- **`Tenant`** (`prisma/schema.prisma:10`): la tienda. Solo tiene `slug` (único, es lo
  que resuelve el storefront), `name` e `isActive`. Todo lo demás son relaciones.
- **`TenantConfig`** (`prisma/schema.prisma:47`): 1:1 con `Tenant`, ~70 columnas. Mezcla
  cinco cosas distintas: vidriera (nombre, contacto, redes, SEO, políticas, tema), reglas
  de venta (modo tienda/carta, métodos de pago y entrega, seña), parámetros de módulos
  (caja, envío, SLA), credenciales cifradas (WhatsApp, Cloudinary, MP) y flags de
  comportamiento de la tienda.

### Quién los lee y quién los escribe

| Operación | Endpoint / script | Archivo |
|---|---|---|
| Crear tenant + config + admin (una transacción) | `POST /auth/register` (público) y `node prisma/create-tenant.js` | `modules/auth/users.service.js:83` |
| Resolver tenant del storefront | todo `/store/*` | `modules/tenants/tenant.middleware.js:81` (`resolveTenantFromSlug`) |
| Leer config (cacheada 600 s en Redis) | `GET /tenant-config/:tenantId` (público), `GET /store/config` | `modules/tenants/tenant-config.service.js:114` |
| Editar config | `PATCH /tenant-config/:tenantId` (permiso `configuracion`) | `modules/tenants/tenant-config.service.js:134` |
| Logo | `PATCH`/`DELETE /tenant-config/:tenantId/logo` | `modules/tenants/tenant-config.service.js:252`, `:304` |
| Reglas de venta (solo nosotros) | `node prisma/set-tenant-profile.js`, `set-cash-register.js`, `set-delivery-pricing.js` | `modules/tenants/lib/tenant-profiles.js` |
| Guards que leen la config **sin cache** | carrito/órdenes en modo carta, caja | `modules/storefront/store-mode.middleware.js:21`, `modules/_frozen/cash-register/order-payments.js:24` |

### Cómo está pensada (y está bien)

- **Tres listas derivadas del schema Zod** gobiernan qué se puede tocar
  (`modules/tenants/tenant-config.schema.js`): `UPDATABLE` (lo que edita el admin del tenant,
  47 campos), `READONLY` (`:669`, las 7 reglas de venta que solo cambiamos nosotros) y
  `SECRET` (`:96`, 4 credenciales que nunca salen). Agregar un campo = Prisma + Zod, sin
  tocar whitelists. [L]
- **Perfiles de venta** (`modules/tenants/lib/tenant-profiles.js:43`): `estandar`, `contraentrega`,
  `produccion-por-sena`, `carta`. Se **materializan** en columnas al crear el tenant;
  editar un perfil después no le cambia las reglas a tiendas que ya venden. [L]
- **Secretos cifrados** con AES-256-GCM y validados contra el proveedor antes de guardar
  (Cloudinary, MP): un token mal pegado falla al guardarlo, no semanas después. [L]
- **Guards contra la base, no contra el cache**: `storeMode` y caja leen la fila directa,
  porque un cache de 10 min serían 10 min vendiendo con la tienda apagada. [L]
- `/tenant-config/:tenantId` con el tenant de la URL ya quedó blindado (`requireOwnTenantParam`,
  `modules/tenants/tenant.middleware.js:72`; ver AUDIT d1). [V]

### Campos: uso real

Cruzado contra backend y los dos fronts. [V]

| Campo(s) | Backend | Panel | Tienda | Veredicto |
|---|---|---|---|---|
| `storeName`, `storeTagline`, `storeDescription`, `contactAddress`, `socialInstagram/Tiktok/Facebook/Youtube` | — | edita | muestra | ✅ en uso |
| `socialWhatsapp`, `contactPhone` | arma el link de WhatsApp del checkout (`modules/orders/lib/whatsapp-link.js:227`) | edita | muestra | ✅ en uso |
| `customerPhoneMode/Country/Area`, `currency`, `locale` | valida y formatea | edita | — | ✅ en uso |
| `storeMode`, `paymentMethodsEnabled`, `fulfillmentMethodsEnabled`, `deposit*` | gobiernan el checkout | lee | lee | ✅ en uso |
| `themeSections` | — | edita | lee | ✅ en uso |
| **`allowCartGuest`** | **nada** | toggle | **nada** | ❌ sin efecto: el carrito de invitado anda siempre |
| **`productVariantsEnabled`** | **nada** | toggle + guía | **nada** | ❌ sin efecto en ningún lado |
| **`showOutOfStock`** | solo el chat LLM (`modules/_beta/chat/tools.js:153`) | toggle | **nada** | ⚠️ el catálogo de la tienda lo ignora |
| **`seoTitle/Description/Keywords`** | — | edita | **nada** | ❌ la tienda no los usa |
| **`shippingPolicy`, `returnsPolicy`, `privacyPolicy`** | — | edita | **nada** | ❌ la tienda no los usa |
| **`socialTwitter`, `socialPinterest`** | — | edita | **nada** | ❌ la tienda no los usa |
| **`themeAccent/Radius/FontDisplay/FontBody/Weight*/Density`** (7) | — | edita (Tema) | lee | ✅ en uso: pisan al tema de la page-spec campo por campo (`apps/storefront/lib/tenant-theme.ts`) |
| `mercadoPagoUserId` | lo escribe al validar el token | **nada** | **nada** | ⚠️ sale en la respuesta pública y nadie lo lee |
| `cashShiftStarts`, `cashRegisterEnabled`, `delivery*`, `orderSlaTargets`, `whatsapp*`, `cloudinary*`, `mercadoPagoAccessToken` | módulos | edita | — | 🧊 de módulos congelados o fuera del MVP |

Resultado: **~20 campos que el admin puede editar no cambian nada en la tienda**. Para un
MVP de portfolio es lo peor de los dos mundos: pantallas de configuración que no hacen
nada.

### Problemas

| # | Severidad | Problema | Dónde | Evidencia |
|---|---|---|---|---|
| T1 | **Alta** | **Cualquiera puede crear una tienda.** `POST /auth/register` es público, y como el SMTP está apagado, auto-verifica: la cuenta queda lista para entrar al panel al instante. Solo lo frena un rate limit de 10 por hora por IP (`shared/middleware/rateLimit.js:280`). Contradice la decisión de producto: las cuentas de admin se entregan a mano | `modules/auth/auth.routes.js:23`, `modules/auth/users.service.js:113` (`autoVerify`) | [L] |
| T2 | Media | **La respuesta pública de la config es la misma que la del panel.** `GET /store/config` y `GET /tenant-config/:id` (sin login) devuelven ~50 campos, incluidos `mercadoPagoUserId`, `whatsappPhoneNumberId`, `cashShiftStarts`, `orderSlaTargets` y flags internos. No son secretos, pero son datos operativos del comercio | `modules/tenants/tenant-config.service.js:35` | [V] |
| T3 | Media | ~20 campos editables sin efecto (tabla de arriba) | — | [V] |
| T4 | Media | **El perfil por defecto prende la caja** (`cashRegisterEnabled: true` en `estandar`). Con caja congelada, todo tenant nuevo nace exigiendo turno abierto para cobrar en el mostrador | `modules/tenants/lib/tenant-profiles.js:64` | [L] |
| T5 | Baja | **Dos nombres para la tienda**: `Tenant.name` (mails de estado de orden y verificación) y `TenantConfig.storeName` (lo que muestra la tienda). Arrancan iguales, pero si el admin cambia el nombre en el panel, los mails siguen con el viejo | `modules/orders/use-cases/update-status.js:136`, `modules/orders/lib/notify.js:54` | [L] |
| T6 | Baja | `Tenant.isActive` se lee (storefront 403, login) pero **no hay forma de cambiarlo** salvo tocar la base | `modules/tenants/tenant.middleware.js`, `modules/auth/users.service.js:252` | [V] grep sin escrituras |
| T7 | Baja | `update`, `uploadLogo` y `deleteLogo` arrancan verificando que el tenant exista. Con el tenant salido del token ya no puede no existir: son 3 queries de más | `modules/tenants/tenant-config.service.js:135`, `:253`, `:305` | [L] |
| T8 | Baja | `update` y `uploadLogo` hacen `upsert` "por si el tenant no tiene config". Desde que el alta crea la config en la misma transacción, la rama `create` es código para tenants viejos | `modules/tenants/tenant-config.service.js:231`, `:282` | [L] |
| T9 | Baja | `uploadLogo` usa `console.warn` en vez del logger | `modules/tenants/tenant-config.service.js:276` | [L] |

### Propuestas

| # | Propuesta | Costo | Resuelve |
|---|---|---|---|
| P1 | **Cerrar el registro público**: `POST /auth/register` solo con `NODE_ENV !== "production"` (o detrás de un flag `ALLOW_SIGNUP`). En producción las tiendas se crean con `prisma/create-tenant.js`, que ya existe | ½ día | T1 |
| P2 | **Dos proyecciones**: `PUBLIC` (lo que pinta la tienda) para `/store/config` y el `GET` sin login, y `ADMIN` (todo lo no secreto) para el panel, que pasa a pedir login | ½ día | T2 |
| P3 | **Decidir campo por campo los ~20 sin efecto**. Opción recomendada para el MVP: sacarlos del formulario del panel (front) y dejarlos en la base; implementar solo los que valgan para la demo (`showOutOfStock` en el catálogo es el más barato) | ½–1 día | T3 |
| P4 | Perfil `estandar` con `cashRegisterEnabled: false` mientras la caja esté congelada | 10 min | T4 |
| P5 | Un solo nombre: los mails usan `storeName ?? tenant.name` | 1 h | T5 |
| P6 | T6–T9 se dejan para la limpieza final; no afectan al MVP | — | — |

### Estado (2026-12-01, rama `fix/revision-tenant`)

| # | Estado | Cómo quedó |
|---|---|---|
| T1 | ✅ | `modules/auth/signup.middleware.js`: en producción `POST /auth/register` responde 404 `SIGNUP_CLOSED` salvo con `ALLOW_SIGNUP=true` **y** SMTP (desde 2026-12-10; antes se abría solo con el SMTP, #50). Fuera de producción sigue abierto. Test: `tests/signup-gate.test.js` |
| T2 | ✅ | `/store/config` devuelve solo `STOREFRONT_FIELDS` (`modules/tenants/tenant-config.service.js`); `GET /tenant-config/:id` pide login y que sea la tienda propia. Tests en `tests/tenant-config.test.js` («quién lee qué de la config») |
| T3 | ✅ backend | Borrados `productVariantsEnabled` (el selector se decide por cantidad de variantes), `allowCartGuest` y `seoKeywords` (migración `20261201120000_tenant_config_drop_unused`). Las 7 columnas `theme*` **se quedan**: la tienda las lee y pisan al tema de la page-spec (`apps/storefront/lib/tenant-theme.ts`); estaban mal marcadas como sin efecto. Para la tarea 12 (front): sacar los toggles y el campo de keywords del panel, implementar `showOutOfStock`, SEO y páginas de políticas en la tienda, y ocultar Twitter/Pinterest del formulario |
| T4 | ✅ tarea 8 | El perfil sigue naciendo con caja, pero con `CASH_DELIVERY_MODULES` apagado la caja no cuenta (`isCashRegisterOn`): no exige turno para cobrar. Al descongelar vuelve sola |
| T5 | ✅ | `modules/tenants/lib/tenant-name.js` (`storeName` y si no, `name`) en notify, update-status, settlement y los mails de users. Test: `tests/tenant-name.test.js` |
| T6 | Abierto | Sin cambios (limpieza final) |
| T7 | ✅ | Sacadas las 3 queries de existencia del tenant |
| T8 | Se queda | Los tests crean tiendas sin config y usan esa rama; no es un bug |
| T9 | ✅ | `logger.warn` con `tenantId` |

**Bug del front encontrado de paso:** el checkout de la tienda muestra siempre los 3 métodos de pago y las 2 formas de entrega, sin mirar `paymentMethodsEnabled` / `fulfillmentMethodsEnabled` (que `/store/config` ya devuelve). El backend rechaza al confirmar. Va con la tarea 12.

---

## 2. `User` y `UserAddress`

### Qué son

- **`User`**: una sola tabla para las cuentas del panel (`ADMIN`, `STAFF`, `CASHIER`, `COURIER`) y los clientes de la tienda (`CUSTOMER`). El email y el username son únicos **por tienda**. El login del panel busca el email en todas las tiendas, así que `modules/staff/staff.service.js` exige además que el email de una cuenta del panel no se repita entre tiendas.
- **`UserAddress`**: libreta de direcciones del cliente logueado, para prellenar el checkout. A lo sumo una por defecto por usuario (índice único parcial en la migración).

### Quién los lee y quién los escribe

| Superficie | Rutas | Archivo |
|---|---|---|
| Panel: sesión | `POST /auth/register` (cerrado en prod sin SMTP), `/auth/login`, `/auth/logout`, `GET /auth/me`, `/auth/verify-email`, `/auth/resend-verification` | `modules/auth/auth.routes.js` → `modules/auth/users.service.js` |
| Panel: equipo | `GET/POST /staff`, `PATCH /staff/:id`, `POST /staff/:id/password` (permiso `equipo`) | `modules/staff/staff.routes.js` → `modules/staff/staff.service.js` |
| Tienda: sesión | `POST /store/auth/register`, `/login`, `/logout`, `GET /me`, `/verify-email`, `/resend-verification` | `modules/auth/store-auth.routes.js` |
| Tienda: direcciones | CRUD `/store/addresses` (con login) | `modules/addresses/store-addresses.routes.js` → `modules/addresses/addresses.service.js` |
| Alta de tienda | `node prisma/create-tenant.js` → `UserModel.register({ trusted: true })` | `prisma/create-tenant.js` |

### Campos: uso real

| Campo | Uso | Estado |
|---|---|---|
| `email`, `password` | login de panel y tienda | ✅ |
| `username` | nombre visible en el panel (equipo, quién cobró) | ✅ |
| `role` | permisos; se relee de la base en cada request con permiso | ✅ |
| `phone` | prellenar el checkout del cliente logueado | ✅ (sin uso en prod: no hay cuentas de cliente) |
| `emailVerified`, `emailVerificationTokenHash/ExpiresAt` | verificación por mail | ⏸ dormido: sin SMTP todo nace verificado |
| `isActive` | desactivar a alguien del equipo sin borrarlo | ✅ (ver U5) |
| `UserAddress.*` | libreta del cliente; bien acotada por `tenantId` + `userId` en cada query | ✅ (sin uso en prod: no hay cuentas de cliente) |

### Problemas

| # | Severidad | Problema | Dónde | Evidencia |
|---|---|---|---|---|
| U1 | **Alta** | **El token de un cliente de la tienda abría rutas del panel.** Tienda y panel firman con la misma clave y el mismo formato, y `verifyToken` no miraba el rol. Un cliente (el registro de la tienda está abierto y se auto-verifica) mandaba su token como cookie `access_token` y leía la config completa, el catálogo del panel, `/orders` y `/auth/me` | `modules/auth/auth.middleware.js` | [V] test que fallaba |
| U2 | Media | **El registro de clientes está abierto en producción** y se auto-verifica sin SMTP, aunque producción no usa cuentas de cliente. Con U1 arreglado, una cuenta así solo ve lo suyo en la tienda: el riesgo es basura en la tabla, no acceso | `modules/auth/store-auth.routes.js:15` | [L] |
| U3 | Media | **`/resend-verification` (panel y tienda) no tiene rate limit.** Hoy no manda nada porque todos están verificados; el día que se prenda el SMTP, cualquiera puede mandarle mails sin límite a una cuenta sin verificar | `modules/auth/auth.routes.js:44`, `modules/auth/store-auth.routes.js:39` | [L] |
| U4 | Baja | **El alta de tienda no chequea que el email del admin esté libre en otras tiendas**, como sí hace `staff.js`. Si se repite, el login del panel (`findFirst` sin orden) deja a una de las dos cuentas sin poder entrar | `modules/auth/users.service.js:84` | [L] |
| U5 | Baja | Una cuenta desactivada sigue leyendo hasta 8 h en las rutas que solo piden `verifyToken` (GET de productos, categorías, promos, órdenes, config) | rutas sin `requirePermission` | [L]; es la tarea 14 del AUDIT |
| U6 | Baja | `GET /auth/me` vuelve a verificar el JWT a mano (ya pasó por `verifyToken`) y devuelve `username`/`email` del token, que pueden estar viejos | `modules/auth/users.service.js:407` | [L] |

### Estado (2026-12-01, rama `fix/revision-user`)

| # | Estado | Cómo quedó |
|---|---|---|
| U1 | ✅ | `verifyToken` solo acepta roles del panel (`PANEL_ROLES`). Se borró el `/cart` del panel (no lo usaba nadie y era la entrada de los clientes; tarea 13 del AUDIT). Los tests de carrito pasaron a `/store/cart` y los de «un cliente no puede» esperan 401. Test: `tests/store-panel-auth-separation.test.js` |
| U2 | ✅ | `POST /store/auth/register` lleva el mismo `requireOpenSignup` que el alta de tiendas |
| U3 | ✅ | `resendVerificationLimiter` (3 por hora por email) en los dos `/resend-verification` |
| U4 | ✅ | `UserModel.register` llama a `assertPanelEmailAvailable`; el test que fijaba el email repetido ahora espera 409 `EMAIL_TAKEN` |
| U5 | ✅ | Tarea 14: las lecturas del panel pasan por `requirePermission`, que relee la cuenta en cada request |
| U6 | ✅ | `/auth/me` lee `username` y `email` de la base. Test en `tests/auth.test.js` |

---

## 3. `Categories`

### Qué es

Árbol de categorías por tienda (`parentId`), con orden (`position`) y tipo (`type`, el mismo enum que `Product.type`): una subcategoría es del tipo de su padre, un producto solo entra en una categoría de su tipo, y la whitelist de un combo solo admite categorías `PRODUCTO`. Nombre único por tienda.

### Quién la lee y quién la escribe

| Superficie | Rutas | Archivo |
|---|---|---|
| Panel | `GET /categories`, `/tree`, `/:id` (solo login); `POST`, `PATCH /:id`, `DELETE /:id` (permiso `catalogo`, con imagen a Cloudinary) | `modules/catalog/categories/categories.routes.js` → `modules/catalog/categories/categories.controller.js` → `modules/catalog/categories/categories.service.js` |
| Tienda | `GET /store/categories` (`?includeChildren`), `/tree`, `/:id` | `modules/catalog/categories/store-categories.routes.js` → `modules/catalog/categories/store-categories.controller.js` |

### Campos: uso real

| Campo | Backend | Panel | Tienda | Estado |
|---|---|---|---|---|
| `name`, `parentId`, `position`, `type` | validación de árbol y tipo | edita | lee | ✅ |
| `isActive` | — | edita | **no filtraba** (solo cafe-sublime filtraba en el front) | ✅ arreglado (C1) |
| `icon` | — | edita | `Categories.tsx` | ✅ |
| `description` | — | edita | maikai | ✅ |
| `imageUrl`, `imgPublicId` | sube, reemplaza y borra en Cloudinary (con rollback si falla la base) | edita | lee | ✅ |

### Lo que está bien

- Cada consulta filtra por `tenantId`. El árbol valida ciclos, padre del mismo tipo y cambio de tipo con la categoría en uso (409 `CATEGORY_TYPE_IN_USE`).
- Borrar exige que no tenga productos ni subcategorías. La cascada sobre `ComboAllowedCategory` solo puede llevarse reglas de una categoría vacía, que no ofrecían nada.
- El árbol tiene cache (300 s) que se invalida en cada escritura.

### Problemas

| # | Severidad | Problema | Dónde | Evidencia |
|---|---|---|---|---|
| C1 | **Media** | **La tienda mostraba las categorías desactivadas**, y también las subcategorías activas de una desactivada. `/store/categories/:id` las devolvía | `modules/catalog/categories/store-categories.controller.js` | [V] test que fallaba |
| C2 | Baja | El árbol mandaba el objeto `parent` completo en cada nodo; nadie lo lee | `modules/catalog/categories/categories.service.js` (`getTree`) | [V] grep en el front |
| C3 | Media | **Los productos de una categoría desactivada siguen en `/store/products`** (también filtrando por esa categoría) | `modules/catalog/products/products.service.js:385` | [L] — decisión de producto, ver abajo |
| C4 | Baja | Dos altas simultáneas con el mismo nombre: el chequeo previo no alcanza y el `P2002` sale como 500 (no hay manejo global de `P2002`) | `modules/catalog/categories/categories.service.js` (`create`/`edit`) | [L] |
| C5 | Baja | Las lecturas del panel solo piden login | `modules/catalog/categories/categories.routes.js` | Tarea 14 del AUDIT |

### Estado (2026-12-01, rama `fix/revision-categories`)

| # | Estado | Cómo quedó |
|---|---|---|
| C1 | ✅ | `onlyActive` en `getAll`, `getTree` y `getById`, que la tienda siempre pasa: visible = activa y con toda la cadena de padres activa. El panel sigue viendo todo. Test: `tests/store-categories-active.test.js` |
| C2 | ✅ | Fuera el `include: { parent }` del árbol |
| C3 | ✅ | Hecho con la tabla 4: ver «Disponible en la tienda» |
| C4 | ✅ | `errorHandler` traduce `P2002` → 409 `ALREADY_EXISTS` y `P2025` → 404 `NOT_FOUND`, para todas las tablas. Test con errores reales de Prisma: `tests/prisma-errors.test.js` |
| C5 | ✅ | Tarea 14: `catalogo` u `ordenes` |

---

## 4. `Product` y `ProductVariant`

### Qué son

`Product` es lo que se muestra; `ProductVariant` es lo que se vende (precio, stock, SKU, atributos). Todo `PRODUCTO` y `SERVICIO` tiene al menos una variante (la default); un `COMBO` tiene precio propio en `Product.price` y se arma con reglas (`ComboAllowedProduct`, `ComboAllowedCategory`).

### Quién los lee y quién los escribe

| Superficie | Rutas | Archivo |
|---|---|---|
| Panel | `GET /products`, `/options`, `/:id`, `/:id/combo-options` (solo login); escrituras con permiso `catalogo`. `/variants`: todo con `catalogo` | `modules/catalog/products/products.routes.js`, `modules/catalog/products/variants.routes.js` → `modules/catalog/products/products.service.js`, `modules/catalog/products/variants.service.js` |
| Tienda | `GET /store/products` (filtros, `?angle=` para destacados), `/options`, `/:id`, `/:id/combo-options` | `modules/catalog/products/store-products.routes.js` |
| Chat de la tienda | `searchProducts`, `getProductDetail`, `checkAvailability`, `createDraftOrder` | `modules/_beta/chat/tools.js` |

### Disponible en la tienda (regla nueva)

Un producto está disponible si **está activo** y **su categoría se ve en la tienda** (activa, con toda la cadena de padres activa) o no tiene categoría. Se aplica en:

- listado, destacados por ángulo y detalle de la tienda (`onlyAvailable` en `getById`);
- herramientas del chat;
- agregar al carrito (producto y combo);
- checkout: `priceItems`, que también usa el mostrador, así que una categoría apagada tampoco se vende en el local.

El panel sigue viendo todo. Cambiar una categoría invalida también el cache de productos. Lo que **no** cubre: un producto de una categoría apagada que es componente de un combo sigue elegible dentro del combo (la whitelist la arma el admin a mano).

### Campos: uso real

| Campo | Backend | Front | Estado |
|---|---|---|---|
| `isCombo` | se escribe siempre igual a `type === "COMBO"` | tienda y panel lo leen | ⚠️ duplicado de `type`; borrar cuando el front lea `type` |
| `compareAtPrice` (precio tachado) | — | **nadie** | 🗑 borrado (P3) |
| `serviceRecipient`, `serviceRecipientLabel` | turnos de servicios | el front no tiene servicios todavía | ⏸ feature sin front |
| `price` (Product) | solo `COMBO` | ✅ | ✅ |
| `saleUnit`, variantes, imágenes | ✅ | ✅ | ✅ |

### Problemas

| # | Severidad | Problema | Dónde | Evidencia |
|---|---|---|---|---|
| P1 | **Media** | **`GET /store/products/:id` devolvía productos desactivados**: el listado los filtraba, el detalle no | `modules/catalog/products/store-products.controller.js` | [V] test que fallaba |
| P2 | Baja | `isCombo` duplica `type` | `modules/catalog/products/products.service.js` | [L] |
| P3 | Baja | `compareAtPrice` no lo muestra ningún front | — | [V] grep |
| P4 | Baja | Plata y stock en `Float` (ya anotado en las revisiones semanales) | `prisma/schema.prisma` | Fuera del MVP |
| P5 | Baja | Las lecturas del panel solo piden login | `modules/catalog/products/products.routes.js` | Tarea 14 del AUDIT |

### Estado (2026-12-01, rama `fix/revision-products`)

| # | Estado | Cómo quedó |
|---|---|---|
| P1 + C3 | ✅ | Regla «disponible en la tienda» (arriba). `hiddenCategoryIds` / `isInHiddenCategory` en `modules/catalog/categories/categories.service.js`. Test: `tests/store-products-available.test.js` (5 de 8 fallaban sin el arreglo) |
| P2 | Se queda | Hasta que el front lea `type` |
| P3 | ✅ | Borrado (migración `20261201130000_product_drop_compare_at_price`). Los «AHORRÁ» de punto-healthy siguen en `savings` de sus datos fuente |
| P4 | Fuera del MVP | — |
| P5 | ✅ | Tarea 14: `catalogo` u `ordenes` |

---

## 5. Combos y descuentos

### Qué son

- **Combo**: un `Product` de tipo `COMBO` con precio propio y una whitelist de lo que se puede elegir. Dos capas: reglas por producto (`ComboAllowedProduct`, con min/max propio y variante fijada opcional) y reglas por categoría (`ComboAllowedCategory`, donde min/max es el total del grupo y los miembros explícitos son opcionales). El cliente elige; `validateComboSelection` (`modules/catalog/combos/combos.service.js`) valida la selección al agregar al carrito y otra vez al pasar a orden.
- **Descuento** (antes «promo»): descuento por cantidad sobre productos `PRODUCTO`, con escalones (`DiscountTier`: desde N unidades, X %). La cantidad suma todas las variantes del producto. Un producto puede estar en un solo descuento activo a la vez. Se aplica en el carrito (lo que se muestra) y en `priceItems` (lo que se cobra), con la misma función.

### Renombre «promo» → «descuento» (2026-12-01)

| Capa | Antes | Ahora |
|---|---|---|
| Tablas y modelos | `Promo`, `PromoTier`, `PromoProduct`, columna `promoId` | `Discount`, `DiscountTier`, `DiscountProduct`, `discountId` (migración `20261201140000_rename_promo_to_discount`, con `RENAME`: conserva los datos) |
| Código | `services/promos.js` (`PromoModel`), `controllers/promos.js`, `routes/promos.js`, `schemas/promo.schema.js` | `modules/catalog/discounts/discounts.service.js` (`DiscountModel`), `modules/catalog/discounts/discounts.controller.js`, `modules/catalog/discounts/discounts.routes.js`, `modules/catalog/discounts/discounts.schema.js` |
| Mensajes | «Promoción creada», «La promoción no existe»… | «Descuento creado», «El descuento no existe»… |
| **API (sin cambios)** | `/promos`, `activePromo`, `promo` en la línea del carrito y en las respuestas, códigos `PROMO_*`, `conflictingPromoId` | Igual: el front los lee. Se renombran junto con el front (tarea 12) |

Único cambio visible en la API: las filas de `tiers` y `products` que devuelve `/promos` traen `discountId` en vez de `promoId` (el front no lo lee).

### Lo que está bien

- La whitelist de combos cubre los casos reales de los tenants cargados (variante fijada, grupos por categoría con mínimo obligatorio, sin anidamiento) y está muy testeada (`tests/combos.test.js`).
- Descuentos: escalones validados (cantidad y porcentaje crecientes, 0 < % < 100), solo para `PRODUCTO`, el conflicto de dos descuentos activos se chequea al crear y al editar, y cada escritura invalida el cache de productos (el detalle trae `activePromo`).

### Problemas

| # | Severidad | Problema | Dónde | Evidencia |
|---|---|---|---|---|
| K1 | **Media** | **El stock de los componentes se validaba para un solo combo.** Recién después se multiplicaba por la cantidad: 3 combos de 2 cookies pasaban con 4 cookies en stock, en el checkout y al sumar combos en el carrito | `modules/catalog/combos/combos.service.js`, `modules/orders/lib/pricing.js`, `modules/cart/cart.service.js` | [V] test que fallaba |
| K2 | Baja | Un componente de un combo que está en una categoría apagada sigue elegible dentro del combo | `modules/catalog/combos/combos.service.js` | [L] — decisión: la whitelist la arma el admin |
| K3 | Baja | Stock en general: el chequeo es por línea, no por el total del pedido (una cookie suelta + un combo con cookies no se suman). Con el stock descontado al entregar, el checkout no es la última palabra | `modules/orders/lib/pricing.js` | [L] |
| K4 | Baja | Lecturas de `/promos` del panel solo piden login | `modules/catalog/discounts/discounts.routes.js` | Tarea 14 |

### Estado (2026-12-01, rama `refactor/descuentos`)

| # | Estado | Cómo quedó |
|---|---|---|
| K1 | ✅ | `validateComboSelection` recibe `comboQty`; el checkout pasa la cantidad de la línea y el carrito la cantidad que queda después de sumar. Test: `tests/combo-stock-multiplier.test.js` |
| K2 | Se queda | Documentado en la regla «disponible en la tienda» (tabla 4) |
| K3 | ✅ | Hecho con la tabla 6 (`assertStockForWholeOrder`) |
| K4 | ✅ | Tarea 14: `catalogo` u `ordenes` |

---

## 6. `Cart` y `CartItem`

### Qué son

Un carrito por dueño: cliente logueado (`userId`, único) o invitado (`guestId` de la cookie `guest_cart_id`, único por tienda). Una línea por producto + variante (`@@unique([cartId, productId, variantId])`); un combo es una línea con `variantId` null y la selección en `comboSelection`; un servicio es una línea de 1 con su turno. Al loguearse, el carrito de invitado se fusiona con el del cliente.

### Quién lo lee y quién lo escribe

Solo la tienda: `GET/DELETE /store/cart`, `POST /store/cart/:productId` (suma 1), `POST /store/cart/combo/:productId`, `PATCH /store/cart/:productId` (resta 1), `PUT /store/cart/:productId` (fija la cantidad). `modules/cart/store-cart.routes.js` → `modules/cart/cart.controller.js` → `modules/cart/cart.service.js`. El `/cart` del panel se borró con la tabla 2.

### Problemas

| # | Severidad | Problema | Dónde | Evidencia |
|---|---|---|---|---|
| R1 | **Media** | **El carrito no tenía total y repetía la fórmula de descuento del checkout** (b1 / tarea 10 del AUDIT). El front sumaba por su cuenta | `modules/cart/cart.controller.js` | [V] test que fallaba |
| R2 | Media | **Fijar la cantidad de un combo no validaba el stock de sus componentes**: `PUT` con 100 combos pasaba | `modules/cart/cart.service.js` (`setQuantity`) | [V] test que fallaba |
| R3 | Media | **Stock por línea, no por pedido** (K3): 3 cookies sueltas + un combo de 2 pasaban con 4 en stock | `modules/orders/lib/pricing.js` | [V] test que fallaba |
| R4 | Baja | Los carritos de invitado abandonados no se borran nunca | — | [L] |
| R5 | Baja | El chequeo de stock al agregar al carrito es por línea (una cookie suelta no mira las del combo); el checkout ya lo corrige con R3 | `modules/cart/cart.service.js` | [L] |

### Estado (2026-12-01, rama `fix/revision-cart`)

| # | Estado | Cómo quedó |
|---|---|---|
| R1 | ✅ | `GET /store/cart` pricea con `priceCartItems` (= `priceItems`, sin chequeo de stock) y devuelve `total` y `checkoutError`. Las líneas toman `price`, `originalPrice` y `promo` de lo priceado; el controller ya no calcula descuentos. Contrato en `front-md-guia/FRONTEND_PRICING.md` §5. Test: `tests/cart-total.test.js` (carrito == orden con descuento activo) |
| R2 | ✅ | `setQuantity` de un combo corre `validateComboSelection` con `comboQty` |
| R3 | ✅ | `assertStockForWholeOrder` en `priceItems`: suma por variante todas las líneas y componentes de combos |
| R4 | Pendiente | Propuesta: borrar carritos de invitado sin cambios hace más de 30 días (un script o un cron). Fuera del MVP |
| R5 | Se queda | El control es el checkout (R3). `checkoutError` del carrito no cubre stock: se pricea sin chequearlo, para que un faltante de último momento no rompa la vista |

---

## 7. `Order` (flujo del MVP)

### Alcance

`Order` tiene más de 60 columnas; buena parte es de caja (`cashSessionId`, archivado) y de delivery (`courierId`, `deliveryRunId`, `deliveredAt`, liquidaciones), congelados (tarea 8 del AUDIT). Esta revisión cubre el flujo del MVP: checkout de la tienda (`use-cases/create.js`), precio (`internal/pricing.js`), lecturas del cliente y seguimiento por token (`use-cases/reads.js`), y cambio de estado del panel.

### Lo que está bien

- **El precio lo decide el server**: el checkout de la tienda lee el carrito del server, nunca líneas del cliente; el mostrador manda qué y cuánto, nunca a cuánto. Todo pasa por `priceItems`.
- Guardas antes de la transacción: modo carta, métodos de pago y entrega habilitados, coordenadas, zona de envío, teléfono y nombre del invitado. El pago mixto y el «abona con» se validan contra el total calculado.
- Seña del tenant respetada también en la tienda; snapshot de dirección, contacto y seña en la orden.
- Seguimiento por token: se guarda el hash, se busca con `tenantId` adentro y con vencimiento, un solo 404 para los tres casos, y la vista de cliente (`customerOrderView`) no expone el teléfono.
- Las escrituras por `id` sin `tenantId` vienen siempre después de cargar la orden con `tenantId`.

### Problemas

| # | Severidad | Problema | Dónde | Evidencia |
|---|---|---|---|---|
| O1 | **Alta** | **Dos «Confirmar» seguidos creaban dos pedidos.** El carrito se leía fuera de la transacción y se vaciaba al final: los dos requests convertían el mismo carrito | `use-cases/create.js` | [V] test que fallaba |
| O2 | Media | **Turnos vencidos en el checkout** (tarea 11): el checkout no validaba la fecha, y la validación del carrito comparaba solo el día (un turno de hoy a las 10 se reservaba a las 18) | `shared/domain/service-booking.js`, `internal/pricing.js` | [V] test que fallaba |
| O3 | Baja | El historial que ve el cliente (`timeline`) incluye las notas que escribe el equipo al cambiar de estado | `modules/orders/orders.controller.js` (`customerOrderView`) | [L] — ¿son para el cliente? |
| O4 | Baja | Plata en `Float` (`total`, `deliveryFee`, montos): se redondea en cada paso (`roundMoney`), pero sigue siendo `Float` | `prisma/schema.prisma` | Fuera del MVP |
| O5 | — | Columnas de caja y delivery en `Order` | — | Tarea 8 (congelar) |

### Estado (2026-12-01, rama `fix/revision-orders`)

| # | Estado | Cómo quedó |
|---|---|---|
| O1 | ✅ | Lo primero de la transacción es borrar las líneas leídas del carrito y verificar que se borraron todas: el segundo request espera el lock del primero, no encuentra nada y sale con 409 `CART_CHANGED` (o 400 `EMPTY_CART` si llegó después). Test: `tests/checkout-guards.test.js` |
| O2 | ✅ | `rejectPast` compara fecha y hora; `priceItems` acepta `rejectPastServices`, que pasan el checkout de la tienda y `GET /store/cart` (así el carrito avisa en `checkoutError`). El mostrador y la revisión no lo pasan |
| O3 | Pendiente | Decidir si las notas de cambio de estado son para el cliente |
| O4 | Fuera del MVP | — |
| O5 | → tarea 8 | — |

---

## Tarea 14 — permisos en las lecturas del panel (2026-12-01)

| Lecturas | Permiso | Por qué |
|---|---|---|
| `GET /products`, `/options`, `/:id`, `/:id/combo-options`; `GET /categories`, `/tree`, `/:id`; `GET /promos`, `/:id` | `catalogo` u `ordenes` | Las usa el catálogo y el mostrador (el cajero tiene `ordenes`) |
| `GET /orders`, `/orders/:id`; `POST /mercadopago/:id` | `ordenes` | Mismo permiso que el resto de `/orders` |
| `GET /delivery/tiers` | `configuracion`, `despacho` u `ordenes` | Se edita en Configuración; la leen el despacho y el mostrador |
| `GET /tenant-config/:id` | cualquier cuenta activa (`requireActiveAccount`) | La usa todo el panel |

`requirePermission` relee rol y `isActive` de la base en cada request, así que una cuenta desactivada deja de leer en el momento. Tests: `tests/permissions.test.js` («lecturas del panel»).
