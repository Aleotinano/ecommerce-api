---
lado: backend
actualizado: 2026-11-30
---

# ARCHITECTURE.md — Omise (backend)

> Mapa para **retomar el hilo** del proyecto. Describe lo que hay en el código al
> 2026-11-30 (commit `e4c1716`), no intenciones. La versión anterior (1330 líneas, del
> 2026-10-01) quedó en git: `git show e4c1716:docs/ARCHITECTURE.md`. Los detalles de
> operación siguen en [DEPLOY.md](DEPLOY.md); los hallazgos y el plan de MVP, en
> [AUDIT.md](AUDIT.md).
>
> **Alcance:** este repo es **solo la API**. La tienda pública y el panel admin viven en
> otro repo (Next.js en Vercel). Lo que el front espera de cada endpoint está en
> `front-md-guia/*.md`.

---

## 1. Qué es y con qué está hecho

Omise es una plataforma **multi-tenant** para comercios locales (tipo Shopify / PedidosYa
chico): cada comercio (tenant) tiene su tienda pública, su panel admin y sus pedidos, sobre
una sola base de datos compartida.

| Pieza | Qué se usa |
|---|---|
| Runtime | Node 24, **JavaScript ESM** (`"type": "module"`), sin build. Entrada: `app.js` |
| HTTP | Express 5 (`app.js:52`), helmet, compression, cookie-parser, CORS propio (`shared/middleware/cors.js`) |
| DB | PostgreSQL + **Prisma 7** con `@prisma/adapter-pg`. Cliente generado en `generated/prisma/` (`shared/infra/prisma.js:3`) |
| Validación | Zod 4 (`schemas/*.schema.js`) vía `shared/middleware/validate.js` |
| Auth | JWT (`jsonwebtoken`) + argon2 para passwords |
| Cache / rate limit | Redis (`ioredis`, `shared/infra/redis.js`, `shared/infra/cache.js`) + `express-rate-limit` |
| Imágenes | Cloudinary por tenant (`shared/storage/`) |
| Pagos | MercadoPago en la cuenta de cada comercio (se ofrece con la cuenta conectada) |
| Tests | Vitest + supertest contra una DB real `omise_test` (`vitest.config.js`, `tests/global-setup.js`) |
| Deploy | Server casero + Cloudflare Tunnel (`api.omise.com.ar`; Funnel `ts.net` como respaldo); fronts en Vercel. Ver [DEPLOY.md](DEPLOY.md) |

---

## 2. Estructura de carpetas

Monolito modular: un módulo por dominio en `modules/`, y lo que comparten todos en
`shared/`. Dentro de cada módulo la convención es **routes → controller → service → Prisma**:
el controller lee `req`, llama al service y arma la respuesta; la lógica de negocio vive
en el service.

| Carpeta | Responsabilidad |
|---|---|
| `app.js` | Arma Express: middlewares globales, monta cada router, `/health`, error handler |
| `config.js`, `config/` | Lee y valida el `.env` (`shared/schemas/env.schema.js`) → `DEFAULTS`. Los clientes de MP son por comercio: `shared/infra/mercadopago-account.js` |
| `modules/<dominio>/` | Un módulo por dominio del MVP: `auth`, `staff`, `tenants`, `catalog/{products,categories,combos,discounts}`, `cart`, `addresses`, `orders`, `payments`, `shipping`, `stats`, `storefront` |
| `modules/_frozen/` | **Caja** y **despacho**: congelados, no se tocan |
| `modules/_beta/` | Chat con LLM, bot de WhatsApp, page-spec y sugerencias de contenido. Fuera del MVP |
| `shared/infra/` | Prisma, Redis, cache, logger, mailer, cifrado |
| `shared/storage/` | Cloudinary (credenciales por tenant) |
| `shared/domain/` | Reglas de negocio que cruzan módulos: redondeo de plata, unidades de venta, turnos de servicios |
| `shared/utils/` | Funciones puras chicas: `createError`, teléfonos, slugs, xlsx, geo |
| `shared/middleware/`, `shared/schemas/` | Middlewares transversales (CORS, rate limit, upload, validación, errores) y schemas Zod comunes |
| `shared/llm/` | Cliente LLM que usan los módulos beta |
| `prisma/` | `schema.prisma`, `migrations/`, seeds (base + uno por tenant real) y scripts de operación |
| `scripts/` | Tareas puntuales: importar movimientos MP, limpiar órdenes, chequear Cloudinary |
| `tests/` | Vitest de integración (pegan a la DB de test). `routes-snapshot.test.js` fija la superficie REST |
| `front-md-guia/` | Guías que le explican al front cómo usar cada endpoint |
| `docs/` | Esta doc, DEPLOY, incidentes y revisiones semanales (vault de Obsidian) |

### Adentro de un módulo

Tres reglas, iguales en todos los módulos, para que abrir la carpeta ya diga qué expone
y qué es soporte:

1. **En la raíz solo van archivos con sufijo**: `<recurso>.routes.js`, `.controller.js`,
   `.service.js`, `.schema.js`, `.middleware.js`, y sus pares públicos `store-<recurso>.*`.
   Un recurso puede tener más de un controller si es grande (`orders` tiene
   `orders`, `order-delivery` y `order-payments`); el router los importa directo, sin index.
2. **Lo que no tiene sufijo va a una de dos carpetas, con el mismo nombre en todos lados**:
   - `use-cases/`: solo cuando el service se partió. `<recurso>.service.js` queda como
     fachada (arma el objeto `XxxModel`, sin lógica) y cada caso de uso vive en su archivo.
   - `lib/`: todo lo demás (helpers, constantes, queries, motores puros, vistas de
     respuesta). Se llama `lib/` y no `internal/` porque otros módulos sí importan de
     acá (`orders/lib/state.js`, `orders/lib/statuses.js`), y no `helpers/` porque no
     todo es chico.
3. **Un sub-recurso con rutas propias y auxiliares propios lleva carpeta con su nombre**
   y repite las reglas 1 y 2 adentro (`payments/movements/`). Si no tiene auxiliares,
   alcanza con sus archivos con prefijo al lado del recurso padre (`catalog/products/variants.*`).

```
modules/orders/
  orders.routes.js  store-orders.routes.js  order-statuses.routes.js  orders.schema.js
  orders.controller.js  order-delivery.controller.js  order-payments.controller.js
  orders.service.js        ← fachada: OrderModel
  use-cases/               ← create, reads, review, payments, delivery, …
  lib/                     ← state, statuses, pricing, payment-ledger, order-view, …
```

---

## 3. Mapa de módulos y estado

| Módulo | Rutas | Estado para el MVP |
|---|---|---|
| Catálogo (productos, variantes, combos, categorías, atributos, promos) | `/products`, `/variants`, `/categories`, `/promos`, `/tenant-attributes`, `/store/products`, `/store/categories` | **MVP** |
| Carrito (invitado y logueado) | `/store/cart` | **MVP** |
| Checkout y órdenes | `/store/orders`, `/orders` | **MVP** |
| Configuración de la tienda (branding, métodos de pago/entrega) | `/tenant-config`, `/store/config`, `/store/page` | **MVP** |
| Auth panel + equipo | `/auth`, `/staff` | **MVP** (registro/login de clientes queda sin uso: se compra como invitado) |
| Estadísticas | `/stats` | Opcional (lee caja: ver AUDIT §e) |
| **Caja (POS)** | `/cash-register` | **Congelado** (apagado por tenant: `TenantConfig.cashRegisterEnabled=false`) |
| **Delivery / despacho** | `/delivery`, `/couriers`, `/delivery-runs`, `/me`, `/orders/:id/dispatch`, `/orders/:id/delivery/*`, `/store/delivery` | **Congelado** |
| Mostrador (venta cargada por el admin) | `POST /orders` con `items` | Fuera del MVP (es el POS sin caja) |
| MercadoPago | `/mercadopago`, `/store/mercadopago` | Por comercio: link con el token de seguimiento, webhook por tenant |
| Movimientos MP | `/movements` | Fuera del MVP |
| WhatsApp bot, chat LLM | `/webhooks/whatsapp`, `/store/chat` | Fuera del MVP |
| Sugerencias de contenido, page-spec | `/content-suggestions`, `/page-spec` | **Beta apagado** por `BETA_MODULES` (`app.js:102-103`, `shared/middleware/betaModules.js`) |

---

## 4. Modelo de datos (Prisma)

`prisma/schema.prisma` tiene **32 modelos**. Todos los de negocio llevan `tenantId` y
`@@index([tenantId])`. Plata en `Float` (no `Decimal`); se redondea a 2 decimales con
`shared/domain/price.js:4` (`roundMoney`).

### Por dominio

| Dominio | Modelos |
|---|---|
| Tenant | `Tenant`, `TenantConfig` (1:1, ~70 columnas: branding, tema, políticas, flags de flujo, credenciales cifradas de WhatsApp/Cloudinary/MP), `TenantAttribute` (catálogo de ejes de variante), `TenantPageSpec` (beta) |
| Usuarios | `User` (rol `ADMIN`/`STAFF`/`CASHIER`/`COURIER`/`CUSTOMER`, único por `[tenantId, email]` y `[tenantId, username]`), `UserAddress` |
| Catálogo | `Categories` (árbol con `parentId`, `type`, `position`), `Product` (`type`: PRODUCTO/COMBO/SERVICIO, `saleUnit`), `ProductVariant` (`attributes` Json, `price`, `stock` Float, `sku`, `isDefault`) |
| Combos | `ComboAllowedProduct`, `ComboAllowedCategory` |
| Descuentos (la API todavía dice `/promos`) | `Discount`, `DiscountTier` (descuento por cantidad), `DiscountProduct` |
| Carrito | `Cart` (de `userId` **o** de `guestId`), `CartItem` (`comboSelection` Json, campos de turno para servicios) |
| Órdenes | `Order` (~70 columnas), `OrderItem` (con `parentItemId` para líneas hijas de combo), `OrderStatusHistory`, `OrderPayment` (libro de cobros) |
| Caja *(congelado)* | `CashRegisterSession`, `CashMovement`, `CashCategory` |
| Delivery *(congelado)* | `Courier`, `DeliveryRun`, `CourierSettlement` |
| Envío | `DeliveryZone` (`shape` GeoJSON); el precio vive en `TenantConfig` |
| Otros | `AccountMovement` (transferencias MP), `ContentSuggestion`, `SuggestionImage` |

### Relaciones del núcleo MVP

```mermaid
erDiagram
  Tenant ||--o| TenantConfig : "config"
  Tenant ||--o{ User : ""
  Tenant ||--o{ Categories : ""
  Tenant ||--o{ Product : ""
  Tenant ||--o{ Cart : ""
  Tenant ||--o{ Order : ""
  Categories ||--o{ Categories : "parentId"
  Categories ||--o{ Product : "categoryId"
  Product ||--|{ ProductVariant : "siempre >=1 (isDefault)"
  Product ||--o{ ComboAllowedProduct : "opciones del combo"
  Product ||--o{ ComboAllowedCategory : "categorías del combo"
  Product ||--o{ DiscountProduct : ""
  Discount ||--o{ DiscountTier : ""
  Discount ||--o{ DiscountProduct : ""
  User |o--o| Cart : "userId (o guestId)"
  Cart ||--o{ CartItem : ""
  CartItem }o--|| ProductVariant : "variantId"
  User |o--o{ Order : "userId null = invitado/bot/mostrador"
  Order ||--|{ OrderItem : ""
  OrderItem }o--|| ProductVariant : ""
  OrderItem |o--o{ OrderItem : "parentItemId (combo)"
  Order ||--o{ OrderStatusHistory : ""
  Order ||--o{ OrderPayment : "libro de cobros"
```

### Cosas del schema que hay que saber

- **Producto siempre con variante default.** Un `PRODUCTO` "simple" igual tiene una
  `ProductVariant` con `isDefault: true`; precio y stock viven en la variante.
  `Product.price` solo se usa como precio del **COMBO** (`shared/domain/price.js:26-31`).
- **`Product.isCombo` es redundante** con `type === "COMBO"`: se escribe
  (`modules/catalog/products/use-cases/create.js:99`, `edit.js:156`) pero nadie lo lee.
- **`Order` acumula columnas de todos los módulos**: pago (`paymentMethod`, `cashAmount`,
  `transferAmount`, `depositAmount`…), revisión (`reviewedAt`), archivo (`archivedAt`,
  `cashSessionId`), despacho (`courierId`, `deliveryRunId`, `runPosition`,
  `attemptFailedAt`, `retryQueuedAt`, `deliveredAt`, `collectedVia`,
  `courierSettlementId`) y tracking (`trackingTokenHash`).
- Enums de estado de orden: `NEW → PROCESSING → READY → COMPLETED` + `CANCELLED`
  (`prisma/schema.prisma:1588`). `paymentStatus` se deriva del libro de cobros.
- 40+ migraciones en `prisma/migrations/`, la última `20261001140000_product_type_servicio`.

---

## 5. Multi-tenancy

**Modelo:** una base compartida; cada fila de negocio lleva `tenantId`. **No hay filtro
automático** (ni extensión de Prisma ni RLS): cada service agrega `tenantId` al `where` a
mano.

### Cómo se resuelve el tenant

| Familia | Fuente del tenant | Dónde |
|---|---|---|
| Panel admin (`/orders`, `/products`, …) | Claim `tenantId` del **JWT** de la cookie `access_token` | `modules/auth/auth.middleware.js:12-39` (`verifyToken` → `req.tenantId`) |
| Storefront (`/store/*`) | **Slug**: subdominio del host o header `X-Tenant-Slug`; se busca el `Tenant` en DB | `modules/tenants/tenant.middleware.js:66-107` (`resolveTenantFromSlug`), montado en `modules/storefront/store.routes.js:26` |
| Webhooks | Del payload (WhatsApp: `phone_number_id` → `TenantConfig.whatsappPhoneNumberId`; MP: `:tenantId` de la URL, y la orden por `external_reference` dentro de ese tenant) | `modules/_beta/whatsapp/whatsapp.routes.js`, `modules/payments/mercadopago.service.js` |

Reglas del slug (`modules/tenants/tenant.middleware.js:29-49`): el subdominio gana sobre el header; se
ignoran hosts locales, `www`/`api`/`app` y el host propio de la API (derivado de
`BASE_URL`). Tenant inexistente → 404, inactivo → 403.

### Qué garantiza el aislamiento y qué no

- **Sí:** cada método de service recibe `tenantId` explícito del controller
  (`req.tenantId`) y lo usa en el primer `findFirst`; los `update({ where: { id } })` que
  siguen corren después de esa lectura (patrón "leer con tenant, escribir por id").
  `tests/isolation-mutations.test.js` cubre productos, variantes, categorías, promos,
  repartidores, caja y órdenes.
- **Sí:** el token del storefront tiene que ser del mismo tenant que el slug
  (`modules/auth/auth.middleware.js:76`).
- **No:** los endpoints que toman el tenant **de la URL** (`/tenant-config/:tenantId`,
  `/tenant-attributes/:tenantId`) no lo comparan con el del token. Ver
  [AUDIT.md §d](AUDIT.md).
- **No:** nada impide que un service nuevo olvide el `tenantId`. Es disciplina, no
  mecanismo.

Cache Redis: namespaced por tenant (`shared/infra/cache.js`, `tenantNs(tenantId)`); el storefront
responde con `Vary: X-Tenant-Slug` (`modules/storefront/store-cache.middleware.js:23`).

---

## 6. Autenticación y permisos

| | Panel admin | Storefront |
|---|---|---|
| Login | `POST /auth/login` → cookie httpOnly `access_token` (`modules/auth/auth.controller.js:7`, `SameSite=None` en prod) | `POST /store/auth/login` → token en el body (8 h), el front lo manda como `Bearer` (`modules/auth/store-auth.controller.js:36-80`) |
| Middleware | `verifyToken` (solo cookie) | `verifyStoreToken` / `optionalStoreAuth` (Bearer, **y si no hay, cae a la cookie del panel**: `modules/auth/auth.middleware.js:4-10`) |
| Permisos | `requirePermission(...)` (`modules/auth/permission.middleware.js:14`) lee rol e `isActive` **de la DB** en cada request | El rol sale del JWT |
| Invitado | — | Cookie httpOnly `guestId` (`modules/cart/guest-cart.middleware.js`), `resolveCartOwner` arma `{ userId }` o `{ guestId }` |

**Roles fijos** y un solo mapa rol → permisos en `modules/auth/lib/permissions.js:37-51`:

| Rol | Permisos |
|---|---|
| `ADMIN` | todos menos `mis-envios` |
| `STAFF` (Encargado) | catálogo, órdenes, despacho, repartidores, caja, estadísticas, sugerencias |
| `CASHIER` | órdenes, caja |
| `COURIER` | `mis-envios` |
| `CUSTOMER` | ninguno (solo storefront) |

En producción **no se crean cuentas de cliente**: se compra como invitado y el admin
recibe sus credenciales a mano. Email (SMTP) está apagado; WhatsApp es el canal.

---

## 7. Endpoints del MVP

Lista completa de rutas: los routers en `routes/` y `routes/store/`. Estos son los que
importan para el MVP.

### Storefront (`/store/*`, tenant por slug)

| Método y ruta | Auth | Archivo | Qué hace |
|---|---|---|---|
| `GET /store/config` | — | `modules/tenants/store-config.routes.js:6` | Branding, métodos de pago/entrega, modo tienda/carta |
| `GET /store/page` | — | `modules/storefront/store-page.routes.js` | Spec de la home |
| `GET /store/categories`, `/tree`, `/:id` | — | `modules/catalog/categories/store-categories.routes.js` | Categorías activas |
| `GET /store/products`, `/:id`, `/:id/combo-options`, … | — | `modules/catalog/products/store-products.routes.js` | Catálogo con filtros y paginado |
| `GET/POST/PATCH/PUT/DELETE /store/cart…` | opcional (invitado ok) | `modules/cart/store-cart.routes.js:19-27` | Carrito; `POST /combo/:productId` para combos |
| `POST /store/orders` | opcional (invitado ok, exige nombre y teléfono) | `modules/orders/store-orders.routes.js:65-74` | **Checkout**: convierte el carrito en orden `NEW`, origen `STORE` |
| `GET /store/orders/track/:token` | token del link | `modules/orders/store-orders.routes.js:90-95` | Seguimiento sin cuenta |
| `PATCH /store/orders/track/:token/contact`, `/:id/contact` | token del link / cliente | `modules/orders/store-orders.routes.js` | Corregir el teléfono mientras la orden está en `NEW` |
| `GET /store/orders`, `/:id` | cliente | `modules/orders/store-orders.routes.js:100-111` | Historial (solo con cuenta) |

Los routers de compra (`/cart`, `/orders`, `/delivery`) llevan `requireShopMode`
(`modules/storefront/store.routes.js:36-40`): un tenant en modo carta (`storeMode: MENU`) no vende.

### Panel admin (tenant por JWT)

| Recurso | Rutas | Permiso |
|---|---|---|
| Sesión | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` | — |
| Productos | `GET/POST/PATCH/DELETE /products…` | `catalogo` para escribir; **lectura solo con `verifyToken`** |
| Variantes | `/variants/:productId…` | `catalogo` |
| Categorías | `/categories…` | `catalogo` para escribir |
| Promos | `/promos…` | `catalogo` para escribir |
| Órdenes | `GET /orders/all`, `/counts`, `/export`, `/:id`; `PATCH /:id` (estado); `POST /:id/review`; `POST /:id/confirm-transfer`, `/confirm-deposit`, `/confirm-payment`, `/payments` | `ordenes` |
| Configuración | `PATCH /tenant-config/:tenantId`, `/logo` | `configuracion` |
| Equipo | `/staff…` | `equipo` |

---

## 8. Dónde vive la lógica de negocio

| Regla | Archivo |
|---|---|
| **Precio de cada línea** (variante, combo, promo por cantidad, stock) — único lugar | `modules/orders/lib/pricing.js:52` (`priceItems`) |
| Crear orden desde el carrito (o desde `items` en mostrador), costo de envío, seña, token de seguimiento, vaciar carrito | `modules/orders/use-cases/create.js:57` |
| Total del carrito para cotizar envío (reusa `priceItems`) | `modules/orders/use-cases/preview.js` |
| Validación de carrito al agregar (producto del tenant, variante, combo válido, turno de servicio) | `modules/cart/cart.service.js:57`, `:158`; `modules/catalog/combos/combos.service.js`; `shared/domain/service-booking.js` |
| Qué le falta a una orden para producirse (revisión, método de pago/entrega, dirección, seña/transferencia confirmada) | `modules/orders/lib/state.js:279-370` (`moneyBlocker`, `collectBlockers`), `:386` (`evaluateOrder`), `:445` (`assertCanProduce`) |
| Transiciones de estado permitidas | `modules/orders/lib/state.js:414` (`assertTransition`) |
| Cambio de estado manual: efectos, historial, mail | `modules/orders/use-cases/update-status.js:25` |
| Aceptar orden: descuenta stock (cancelar lo devuelve) | `modules/orders/use-cases/update-status.js` (+ `lib/stock.js`) |
| Completar orden: sella el cobro pendiente en efectivo (la transferencia tiene que estar confirmada), lo registra en caja si está prendida | `modules/orders/lib/complete.js` (+ `lib/payment-ledger.js`) |
| Cobros (`OrderPayment`) y `paymentStatus` derivado | `modules/orders/use-cases/payments.js`, `modules/orders/lib/state.js:246` |
| Aceptación de órdenes de la tienda (al pasarlas a producción) y corrección con `review` | `modules/orders/use-cases/update-status.js`, `modules/orders/lib/state.js` (`needsAcceptance`), `modules/orders/use-cases/review.js` |
| Catálogo de estados y textos (admin, cliente, mail) | `modules/orders/lib/statuses.js:45` |
| Productos, variantes default, cambio de tipo | `modules/catalog/products/use-cases/` (fachada en `products.service.js`), `modules/catalog/products/variants.service.js` |
| Perfiles de flujo de venta por tenant | `modules/tenants/lib/tenant-profiles.js` |

**Stock:** no se reserva al crear la orden; se descuenta al **completar** (o al entregar,
con delivery). Se valida contra el stock actual al agregar al carrito y al hacer
checkout.

---

## 9. Flujo principal (tienda → pedido → admin)

```mermaid
sequenceDiagram
  autonumber
  actor C as Cliente (tienda Next.js)
  participant S as API /store/*
  participant DB as PostgreSQL
  actor A as Admin (panel)
  participant P as API panel

  C->>S: GET /store/config + /store/products (X-Tenant-Slug)
  S->>DB: resolveTenantFromSlug -> Tenant.id
  S-->>C: catálogo del tenant
  C->>S: POST /store/cart/:productId
  S->>S: resolveCartOwner (cookie guestId si no hay sesión)
  S->>DB: Cart + CartItem (valida producto/variante/stock del tenant)
  C->>S: POST /store/orders {nombre, teléfono, entrega, pago}
  S->>DB: tx: priceItems -> Order NEW (origin STORE) + OrderItem + historial, y vacía el carrito
  S-->>C: orden + tracking.token + link de WhatsApp
  C-->>A: (manda el pedido por WhatsApp)
  A->>P: GET /orders/all (cookie access_token)
  A->>P: POST /orders/:id/confirm-transfer (si pagó por transferencia)
  A->>P: PATCH /orders/:id {status: PROCESSING} (la acepta)
  A->>P: PATCH /orders/:id {status: READY -> COMPLETED}
  P->>DB: PROCESSING: descuenta stock / COMPLETED: sella cobro (+ caja si está prendida)
  C->>S: GET /store/orders/track/:token
```

Transiciones permitidas (`ORDER_TRANSITIONS` en `modules/orders/lib/state.js`). Los saltos hacia
adelante están permitidos; pasar a `PROCESSING`/`READY`/`COMPLETED` exige que la orden pueda
producirse (`assertCanProduce`) y, si es de la tienda, la deja aceptada (`needsAcceptance`).

```mermaid
flowchart LR
  NEW -->|"Preparar: la acepta y descuenta stock"| PROCESSING
  NEW --> READY
  NEW --> COMPLETED
  PROCESSING --> READY
  PROCESSING --> COMPLETED
  READY -->|"sella cobro"| COMPLETED
  NEW --> CANCELLED
  PROCESSING --> CANCELLED
  READY --> CANCELLED
```

---

## 10. Guía de lectura para retomar el código

Orden sugerido, de afuera hacia adentro (≈2 horas):

1. `app.js` — qué está montado y en qué orden.
2. `modules/tenants/tenant.middleware.js`, `modules/auth/auth.middleware.js`, `modules/auth/permission.middleware.js`,
   `modules/auth/lib/permissions.js` — quién es el tenant y quién es el usuario.
3. `modules/storefront/store.routes.js` → `modules/cart/store-cart.routes.js` → `modules/cart/cart.controller.js` →
   `modules/cart/cart.service.js` — el carrito completo.
4. `modules/orders/store-orders.routes.js` → `modules/orders/orders.controller.js:19` (`create`) →
   `modules/orders/use-cases/create.js` → `modules/orders/lib/pricing.js` — el
   checkout.
5. `modules/orders/lib/statuses.js` → `modules/orders/lib/state.js` →
   `modules/orders/use-cases/update-status.js` → `modules/orders/lib/complete.js` —
   la vida de la orden.
6. `modules/orders/orders.routes.js` — lo que hace el panel con las órdenes.
7. `prisma/schema.prisma` — los modelos `Product`, `ProductVariant`, `Cart`, `Order`.
8. Recién después: `modules/catalog/products/` (fachada + `use-cases/`) y los módulos congelados.

Para cada endpoint hay tests de integración en `tests/` con el mismo nombre de dominio
(`orders-guest-checkout.test.js`, `storefront.test.js`, `isolation-mutations.test.js`,
…): son la mejor documentación del comportamiento esperado.
