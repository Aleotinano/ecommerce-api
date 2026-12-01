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
| 5 | `ComboAllowedProduct`, `ComboAllowedCategory`, `Promo`, `PromoTier`, `PromoProduct` | pendiente |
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
| Crear tenant + config + admin (una transacción) | `POST /auth/register` (público) y `node prisma/create-tenant.js` | `services/users.js:83` |
| Resolver tenant del storefront | todo `/store/*` | `middleware/tenant.js:81` (`resolveTenantFromSlug`) |
| Leer config (cacheada 600 s en Redis) | `GET /tenant-config/:tenantId` (público), `GET /store/config` | `services/tenant-config.js:114` |
| Editar config | `PATCH /tenant-config/:tenantId` (permiso `configuracion`) | `services/tenant-config.js:134` |
| Logo | `PATCH`/`DELETE /tenant-config/:tenantId/logo` | `services/tenant-config.js:252`, `:304` |
| Reglas de venta (solo nosotros) | `node prisma/set-tenant-profile.js`, `set-cash-register.js`, `set-delivery-pricing.js` | `services/tenant-profiles.js` |
| Guards que leen la config **sin cache** | carrito/órdenes en modo carta, caja | `middleware/storeMode.js:21`, `services/cash-register/order-payments.js:24` |

### Cómo está pensada (y está bien)

- **Tres listas derivadas del schema Zod** gobiernan qué se puede tocar
  (`schemas/tenant-config.schema.js`): `UPDATABLE` (lo que edita el admin del tenant,
  47 campos), `READONLY` (`:669`, las 7 reglas de venta que solo cambiamos nosotros) y
  `SECRET` (`:96`, 4 credenciales que nunca salen). Agregar un campo = Prisma + Zod, sin
  tocar whitelists. [L]
- **Perfiles de venta** (`services/tenant-profiles.js:43`): `estandar`, `contraentrega`,
  `produccion-por-sena`, `carta`. Se **materializan** en columnas al crear el tenant;
  editar un perfil después no le cambia las reglas a tiendas que ya venden. [L]
- **Secretos cifrados** con AES-256-GCM y validados contra el proveedor antes de guardar
  (Cloudinary, MP): un token mal pegado falla al guardarlo, no semanas después. [L]
- **Guards contra la base, no contra el cache**: `storeMode` y caja leen la fila directa,
  porque un cache de 10 min serían 10 min vendiendo con la tienda apagada. [L]
- `/tenant-config/:tenantId` con el tenant de la URL ya quedó blindado (`requireOwnTenantParam`,
  `middleware/tenant.js:72`; ver AUDIT d1). [V]

### Campos: uso real

Cruzado contra backend y los dos fronts. [V]

| Campo(s) | Backend | Panel | Tienda | Veredicto |
|---|---|---|---|---|
| `storeName`, `storeTagline`, `storeDescription`, `contactAddress`, `socialInstagram/Tiktok/Facebook/Youtube` | — | edita | muestra | ✅ en uso |
| `socialWhatsapp`, `contactPhone` | arma el link de WhatsApp del checkout (`lib/whatsapp-link.js:227`) | edita | muestra | ✅ en uso |
| `customerPhoneMode/Country/Area`, `currency`, `locale` | valida y formatea | edita | — | ✅ en uso |
| `storeMode`, `paymentMethodsEnabled`, `fulfillmentMethodsEnabled`, `deposit*` | gobiernan el checkout | lee | lee | ✅ en uso |
| `themeSections` | — | edita | lee | ✅ en uso |
| **`allowCartGuest`** | **nada** | toggle | **nada** | ❌ sin efecto: el carrito de invitado anda siempre |
| **`productVariantsEnabled`** | **nada** | toggle + guía | **nada** | ❌ sin efecto en ningún lado |
| **`showOutOfStock`** | solo el chat LLM (`services/chat/tools.js:153`) | toggle | **nada** | ⚠️ el catálogo de la tienda lo ignora |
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
| T1 | **Alta** | **Cualquiera puede crear una tienda.** `POST /auth/register` es público, y como el SMTP está apagado, auto-verifica: la cuenta queda lista para entrar al panel al instante. Solo lo frena un rate limit de 10 por hora por IP (`middleware/rateLimit.js:280`). Contradice la decisión de producto: las cuentas de admin se entregan a mano | `routes/users.js:23`, `services/users.js:113` (`autoVerify`) | [L] |
| T2 | Media | **La respuesta pública de la config es la misma que la del panel.** `GET /store/config` y `GET /tenant-config/:id` (sin login) devuelven ~50 campos, incluidos `mercadoPagoUserId`, `whatsappPhoneNumberId`, `cashShiftStarts`, `orderSlaTargets` y flags internos. No son secretos, pero son datos operativos del comercio | `services/tenant-config.js:35` | [V] |
| T3 | Media | ~20 campos editables sin efecto (tabla de arriba) | — | [V] |
| T4 | Media | **El perfil por defecto prende la caja** (`cashRegisterEnabled: true` en `estandar`). Con caja congelada, todo tenant nuevo nace exigiendo turno abierto para cobrar en el mostrador | `services/tenant-profiles.js:64` | [L] |
| T5 | Baja | **Dos nombres para la tienda**: `Tenant.name` (mails de estado de orden y verificación) y `TenantConfig.storeName` (lo que muestra la tienda). Arrancan iguales, pero si el admin cambia el nombre en el panel, los mails siguen con el viejo | `services/orders/use-cases/update-status.js:136`, `services/orders/internal/notify.js:54` | [L] |
| T6 | Baja | `Tenant.isActive` se lee (storefront 403, login) pero **no hay forma de cambiarlo** salvo tocar la base | `middleware/tenant.js`, `services/users.js:252` | [V] grep sin escrituras |
| T7 | Baja | `update`, `uploadLogo` y `deleteLogo` arrancan verificando que el tenant exista. Con el tenant salido del token ya no puede no existir: son 3 queries de más | `services/tenant-config.js:135`, `:253`, `:305` | [L] |
| T8 | Baja | `update` y `uploadLogo` hacen `upsert` "por si el tenant no tiene config". Desde que el alta crea la config en la misma transacción, la rama `create` es código para tenants viejos | `services/tenant-config.js:231`, `:282` | [L] |
| T9 | Baja | `uploadLogo` usa `console.warn` en vez del logger | `services/tenant-config.js:276` | [L] |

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
| T1 | ✅ | `middleware/signup.js`: en producción `POST /auth/register` responde 404 `SIGNUP_CLOSED` hasta que haya SMTP; ahí se abre solo. Fuera de producción sigue abierto. Test: `tests/signup-gate.test.js` |
| T2 | ✅ | `/store/config` devuelve solo `STOREFRONT_FIELDS` (`services/tenant-config.js`); `GET /tenant-config/:id` pide login y que sea la tienda propia. Tests en `tests/tenant-config.test.js` («quién lee qué de la config») |
| T3 | ✅ backend | Borrados `productVariantsEnabled` (el selector se decide por cantidad de variantes), `allowCartGuest` y `seoKeywords` (migración `20261201120000_tenant_config_drop_unused`). Las 7 columnas `theme*` **se quedan**: la tienda las lee y pisan al tema de la page-spec (`apps/storefront/lib/tenant-theme.ts`); estaban mal marcadas como sin efecto. Para la tarea 12 (front): sacar los toggles y el campo de keywords del panel, implementar `showOutOfStock`, SEO y páginas de políticas en la tienda, y ocultar Twitter/Pinterest del formulario |
| T4 | → tarea 8 | Va con el congelamiento de caja: dos tests y `set-tenant-profile` fijan a propósito que el perfil `estandar` nace con caja |
| T5 | ✅ | `helpers/tenant-name.js` (`storeName` y si no, `name`) en notify, update-status, settlement y los mails de users. Test: `tests/tenant-name.test.js` |
| T6 | Abierto | Sin cambios (limpieza final) |
| T7 | ✅ | Sacadas las 3 queries de existencia del tenant |
| T8 | Se queda | Los tests crean tiendas sin config y usan esa rama; no es un bug |
| T9 | ✅ | `logger.warn` con `tenantId` |

**Bug del front encontrado de paso:** el checkout de la tienda muestra siempre los 3 métodos de pago y las 2 formas de entrega, sin mirar `paymentMethodsEnabled` / `fulfillmentMethodsEnabled` (que `/store/config` ya devuelve). El backend rechaza al confirmar. Va con la tarea 12.
