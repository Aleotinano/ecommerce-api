---
lado: backend
fecha: 2026-11-30
commit: e4c1716
---

# AUDIT.md — auditoría para cerrar el MVP

> **Objetivo:** un MVP mostrable para portfolio con tienda pública, carrito, checkout y
> panel admin básico. **Caja (POS) y delivery quedan congelados.**
> Arquitectura de referencia: [ARCHITECTURE.md](ARCHITECTURE.md).
>
> **Convención de evidencia**
> - **[V]** = verificado corriendo una herramienta (comando exacto en §a).
> - **[L]** = inferido leyendo código; no se ejecutó.
> - **[R#n]** = hallazgo que ya estaba en `docs/Revision-semanal-*.md` con el número `n`;
>   acá se re-verificó contra el código.
>
> **Alcance:** solo backend. Lo que depende del front (otro repo) se marca *no verificado*.
> No se corrieron los tests (`pnpm test` pega a la DB `omise_test` y requiere Postgres
> arriba); es la primera tarea del plan (§g).

---

## Resumen

1. **El núcleo está sano.** Hay capas claras, un único lugar donde se calcula el precio
   (`modules/orders/lib/pricing.js:52`), 97 archivos de tests de integración y
   tests de aislamiento entre tenants. **Recomendación: terminar con el código actual**
   (§f).
2. **Hay un agujero crítico de aislamiento:** `PATCH /tenant-config/:tenantId` y
   `PUT /tenant-attributes/:tenantId` toman el tenant **de la URL**. El admin de un tenant
   puede reescribir la configuración de otro, incluidas sus credenciales
   (§d1, [L]).
3. **La auth del storefront y la del panel están mezcladas** ([R#1], [R#2]): el
   storefront acepta la cookie del panel, el login de la tienda no filtra por rol y el
   logout de la tienda borra la cookie del panel (§d2).
4. **Código muerto: poco.** knip encontró 11 archivos sin uso en producción (los del
   pipeline de imágenes con IA y scripts viejos de migración), 66 exports sin uso fuera de
   tests y 2 dependencias de más. ESLint **no corre**: falta la flat config (§a).
5. **Caja y delivery se pueden apagar sin tocar el núcleo**: los dos ya tienen flag por
   tenant y sus enganches con órdenes son pocos y conocidos (§e).
6. El plan de §g cierra el MVP en **17 días de trabajo** dentro de 4 semanas, con margen.

---

## a) Código muerto

### Comandos ejecutados [V]

| Herramienta | Comando | Resultado |
|---|---|---|
| ESLint | `pnpm exec eslint .` | **Falla**: ESLint 9.39 no encuentra `eslint.config.js`. La config está en `package.json#eslintConfig` (formato legacy, ignorado en v9) |
| ESLint (legacy, solo reglas de código muerto) | `ESLINT_USE_FLAT_CONFIG=false pnpm exec eslint --no-eslintrc --env node,es2022 --parser-options=ecmaVersion:latest,sourceType:module --rule '{"no-unused-vars":"error","no-undef":"error","no-unreachable":"error","no-dupe-keys":"error"}' app.js config.js controllers lib middleware routes services helpers utils schemas` | 6 errores, todos `no-unused-vars` |
| standard | `pnpm exec standard` | 34 344 líneas de salida. 99 % es estilo: `semi` (16 791), `quotes` (13 090), `comma-dangle` (3 415). El código está escrito en estilo Prettier (comillas dobles y `;`), así que **el linter declarado no coincide con el estilo real** y nadie lo corre |
| tsc | `pnpm exec tsc --noEmit --allowJs --checkJs --skipLibCheck --module nodenext --moduleResolution nodenext --target es2022 --types node app.js scripts/*.js` | 429 errores. ~230 son tipos de Zod 4 en `schemas/` (TS2769/TS2353, ruido), ~45 son `error.details`/`error.code` sobre `Error` (ruido) y ~25 son JSDoc incompleto. **Ninguno resultó ser un bug de runtime** en los que revisé |
| knip (con tests) | `pnpm dlx knip@5 --config <scratchpad>/knip.json` (entradas: `app.js`, `prisma/**`, `scripts/*`, `tests/**`) | 0 archivos sin uso, 36 exports sin uso, 3 deps + 5 devDeps sin uso |
| knip (producción) | `pnpm dlx knip@5 --config <scratchpad>/knip-prod.json --production` (sin tests ni seeds) | **11 archivos** y **66 exports** sin uso en producción |
| Prisma | `pnpm exec prisma validate` | Schema válido |

No se crearon archivos de config en el repo: las configs de knip viven en el scratchpad
de la sesión.

### Archivos sin uso en producción [V knip --production]

| Archivo | Qué es | Acción |
|---|---|---|
| `lib/llm/image.js`, `lib/llm/image-prompt.js`, `lib/llm/providers/gemini-image.js`, `services/content-suggestions/images.js` | Pipeline de generación de imágenes con IA. Solo lo importan sus tests (`tests/llm-image.test.js`, `tests/image-prompt.test.js`, `tests/content-suggestions-images.test.js`) | Mover a una rama o borrar junto con sus tests. Módulo beta |
| `prisma/migrate-product-types.js`, `prisma/migrate-collapse-product-types.js`, `prisma/pre-type-migration-snapshot.json` | Migraciones de datos ya aplicadas (colapso a PRODUCTO/COMBO) | Borrar |
| `prisma/backfill-tenant-config.js`, `prisma/reset.js`, `prisma/verify.js`, `prisma/admin.js` | Scripts sueltos sin entrada en `package.json` | Revisar uno por uno; dejar solo los que se usan en operación |
| `vitest.config.js` | Falso positivo (knip con el plugin de vitest apagado) | — |

### Exports sin uso (selección) [V knip]

Sin uso en ningún lado, ni en tests:

| Export | Lugar |
|---|---|
| `childLogger` | `shared/infra/logger.js:34` |
| `getTenantAccount` | `modules/payments/movements/use-cases/import.js:32` |
| `toPublicReceipt` | `modules/orders/order-receipts.service.js:229` |
| `toPublicStatus` | `modules/orders/lib/statuses.js:148` |
| `assertPanelEmailAvailable` | `modules/staff/staff.service.js:27` |
| `generateSkuSequential` | `modules/catalog/products/lib/sku.js:39` |
| `buildCourierWhatsappMessage`, `buildCourierRouteMessage` | `modules/orders/lib/whatsapp-link.js:263`, `:361` |
| `buildOrdersWorkbook` | `modules/orders/lib/export.js:89` |
| `buildSessionWorkbook`, `buildPeriodWorkbook` | `modules/_frozen/cash-register/export.js:63`, `:240` |
| `tenantSlugSchema` | `modules/auth/auth.schema.js:3` |
| `comboOption`, `comboCategoryOption`, `SERVICE_RECIPIENTS`, `productId` | `modules/catalog/products/products.schema.js:25`, `:49`, `:105`, `:460` |
| `categoryId` / `variantId` | `modules/catalog/categories/categories.schema.js:93`, `modules/catalog/products/variants.schema.js:93` |
| `DELIVERY_RUN_SELECT` | `modules/orders/lib/query.js:75` |

Usados **solo** por tests (30 más, ver salida de `--production`). Los relevantes:
`resolveTenantSlug` (`modules/tenants/tenant.middleware.js:51`, middleware que ya no se monta),
`archiveOrder` (`modules/orders/lib/archive.js:184`), `generateSku` (`modules/catalog/products/lib/sku.js:33`),
`pickDeliveryTier` (`modules/shipping/lib/pricing.js:18`).

La mayoría de los exports de `schemas/` son constantes exportadas "por las dudas": quitar
el `export` es seguro y no cambia comportamiento.

### Variables sin uso [V ESLint]

| Lugar | Qué | Relevancia |
|---|---|---|
| `shared/storage/credentials.js:139` | `requirePlatformAccount(tenantId)` no usa `tenantId` | Baja |
| `modules/orders/lib/whatsapp-link.js:263` | parámetro `courier` | Baja (función sin uso entera) |
| `modules/payments/movements/use-cases/candidates.js:99` | `score` calculado y descartado | Revisar: puede ser lógica a medio terminar |
| `modules/auth/auth.middleware.js:34`, `modules/auth/users.service.js:407` | `catch (error)` sin usar | Cosmético |
| `shared/middleware/errorHandler.js:4` | `next` | Necesario: Express detecta el error handler por la aridad 4. **No borrar** |

### Dependencias [V knip, revisado a mano]

| Dependencia | Veredicto |
|---|---|
| `morgan` | **Sin uso** (el logging HTTP es `pino-http`, `shared/middleware/httpLogger.js`). Quitar |
| `pg` | Lo usa `@prisma/adapter-pg` por dentro; knip no lo ve. Dejar |
| `@prisma/client-runtime-utils` | Lo importa el cliente generado (`generated/prisma/runtime/client.js`). Falso positivo. Dejar |
| `pino-pretty` | Se carga por string como transport (`shared/infra/logger.js:24`). Falso positivo |
| `@types/pg`, `tsx` | Sin uso. Quitar |
| `eslint`, `standard` | Instalados pero el lint no corre (ver arriba). Arreglar la config o quitarlos |

### Prisma: modelos y campos [L, grep de cada campo en `services/ controllers/ routes/ lib/ middleware/ helpers/ schemas/`]

- **Todos los modelos se usan.** Los que tienen una sola referencia (`TenantPageSpec`,
  `CourierSettlement`, `DeliveryTier`) son de módulos beta o congelados.
- Los "campos sin referencia" que salen del grep son todos **back-relations** que Prisma
  exige (`Tenant.carts`, `Product.cartItems`, …). No son código muerto.
- Columnas escalares que se escriben pero **nadie lee** o que **no tienen efecto en el
  backend**:

| Campo | Situación |
|---|---|
| `Product.isCombo` | Se escribe (`modules/catalog/products/products.service.js:761`, `:986`), nunca se lee. Redundante con `type` |
| `TenantConfig.allowCartGuest` | Solo existe en el schema Zod (`modules/tenants/tenant-config.schema.js:374`). El carrito de invitado se permite siempre [R#7] |
| `TenantConfig.productVariantsEnabled` | Solo en el schema Zod (`:383`). Sin efecto en el backend; si el front lo usa, *no verificado* |
| `TenantConfig.seo*`, `theme*`, `social*`, políticas | Solo los consume el front. Correcto |

---

## b) Lógica huérfana o duplicada

| # | Hallazgo | Dónde | Riesgo | Evidencia |
|---|---|---|---|---|
| b1 ✅ | **El precio del carrito se calcula dos veces** (resuelto 2026-12-01). `GET /store/cart` reimplementa el descuento por promo en el controller y no devuelve total; el checkout lo calcula en `priceItems`. Si las dos fórmulas se separan, el cliente ve un precio y paga otro | `modules/cart/cart.controller.js:28-80` vs `modules/orders/lib/pricing.js:61-150`. Ya existe `previewCartTotal` (`modules/orders/use-cases/preview.js`) que reusa `priceItems` | Medio | [L] |
| b2 | El front tiene que **sumar el total a mano** (`front-md-guia/FRONTEND_CHECKOUT.md:114`): tercera copia de la fórmula, en otro repo | front | Medio | [L] |
| b3 ✅ | **Carrito del panel (`/cart`) huérfano** (borrado 2026-12-01). El mostrador pasa `items` explícitos y "el carrito del admin no tiene nada que ver" (`modules/orders/use-cases/create.js:46-49`), pero `routes/cart.js` sigue montado (`app.js:91`) | `routes/cart.js`, `modules/cart/cart.controller.js` (compartido con `/store/cart`) | Bajo | [L]; uso desde el panel *no verificado* |
| b4 ✅ | (Resuelto 2026-12-01: sin caja, el tablero corta lo terminado por día, `buildAdminOrdersWhere({ terminalSince })`.) `modules/orders/lib/archive.js` solo se dispara al **cerrar caja** (`modules/_frozen/cash-register/use-cases/session.js:173`). Con caja apagada, las órdenes terminadas no se archivan nunca y el tablero crece sin límite | `modules/orders/lib/archive.js:62` | Medio para el MVP | [L] |
| b5 ✅ | (Resuelto 2026-12-02: el controller se partió en `orders`, `order-delivery` y `order-payments`, y las vistas pasaron a `modules/orders/lib/order-view.js`.) `modules/orders/orders.controller.js` (1079 l.) arma 5 vistas distintas de una orden (cliente, staff, lista, mostrador, tracking) con helpers locales (`fulfillmentOf`, `comboOf`, `serviceBookingOf`, …). Es lógica de presentación en el controller, no duplicada, pero difícil de seguir | `modules/orders/orders.controller.js:1-275` | Bajo | [L] |
| b6 | El webhook de MercadoPago no es idempotente: un reintento con la orden todavía no `COMPLETED` registra el cobro de nuevo [R#5] | `modules/payments/mercadopago.service.js:110-160` | Bajo (MP apagado) | [L] |
| b7 ✅ | (Resuelto en la tarea 5.) Textos rotos por encoding (`"Pago no aprobado todav�a"`, `"inv�lida"`) y `console.log` en vez del logger | `modules/payments/mercadopago.service.js:117`, `:124`, `:145` | Cosmético | [V] (salida de `sed`) |
| b8 ✅ | (Resuelto en la tarea 5.) 9 archivos con BOM UTF-8 (`app.js`, `modules/stats/stats.routes.js`, `modules/stats/stats.controller.js`, `services/stats*.js`, `modules/stats/stats.schema.js`) | — | Cosmético | [V standard `unicode-bom`] |
| b9 | `import` duplicado de `express` | `modules/_beta/whatsapp/whatsapp.routes.js:1-2` | Cosmético | [V standard] |

No encontré funciones de negocio viejas compitiendo con las nuevas en el núcleo: el
colapso de tipos de producto, el cálculo de precio y la máquina de estados tienen una
sola implementación cada uno. La deuda está en los **bordes** (controllers, carrito
del panel, MercadoPago).

---

## c) Estado del flujo MVP

| Flujo | Estado backend | Qué hay | Qué falta / riesgo | Evidencia |
|---|---|---|---|---|
| **Tienda pública** (config, categorías, catálogo, combos, modo carta) | **Completo** | `routes/store/{config,page,categories,products}.js`, `modules/catalog/products/products.service.js`, `modules/catalog/categories/categories.service.js`, cache por tenant | Nada bloqueante. `showOutOfStock` lo aplica el front | [L] + tests `storefront.test.js`, `store-mode-menu.test.js` (no corridos) |
| **Carrito** (invitado y logueado, combos, servicios, promos) | **Completo con riesgo** | `modules/cart/store-cart.routes.js:19-27`, `modules/cart/cart.service.js`, `modules/cart/guest-cart.middleware.js` | Total no viene del server y la promo se calcula en el controller (b1, b2). Fecha de turno se valida solo al agregar [R#44]. ~~Cambio de tipo de producto rompe carritos vivos [R#45]~~ (resuelto, tarea 15) | [L] |
| **Checkout** (invitado, retiro/envío, efectivo/transferencia, seña, link de WhatsApp, tracking) | **Completo** | `modules/orders/store-orders.routes.js:65-74`, `modules/orders/use-cases/create.js:57`, `pricing.js:52` | Sin reserva de stock: dos clientes pueden comprar la última unidad [R#26]. El pago online (MP) está apagado: el MVP cobra por transferencia/efectivo y se confirma a mano | [L] + `orders-guest-checkout.test.js`, `orders-guest-tracking.test.js`, `orders-checkout-whatsapp.test.js` |
| **Panel admin: login y equipo** | **Completo** | `modules/auth/auth.routes.js`, `modules/staff/staff.routes.js`, `modules/auth/lib/permissions.js` | Auth mezclada con la tienda (§d2) | [L] |
| **Panel admin: catálogo** | **Completo** | `routes/{productos,variants,categories,promos,tenant-attributes}.js` | `tenant-attributes` con tenant de la URL (§d1). Catálogo de atributos "one-time": no se puede sumar un eje [R#46] | [L] + `isolation-mutations.test.js` |
| **Panel admin: órdenes** | **Completo, con dependencia de caja** | `modules/orders/orders.routes.js`, `services/orders/*` | Archivado depende de caja (b4). La pantalla tiene acciones de despacho que con delivery congelado hay que ocultar en el front | [L] |
| **Panel admin: configuración** | **Roto en seguridad** | `modules/tenants/tenant-config.routes.js` | IDOR entre tenants (§d1) | [L] |
| **Front (tienda y panel)** | *No verificado* | Otro repo | Revisar que no use `/cart` del panel, que oculte caja/delivery, y cómo calcula el total | — |

---

## d) Problemas de arquitectura y seguridad

### d1. CRÍTICO — Configuración de otro tenant por URL [V] — ✅ resuelto 2026-11-30

> **Resuelto.** Confirmado con tests antes del fix (otro tenant obtenía 200/200/201).
> Guard `requireOwnTenantParam` (`modules/tenants/tenant.middleware.js`) en las 4 rutas de escritura;
> 5 casos nuevos en `tests/isolation-mutations.test.js`. Suite completa: 1396/1396.

- `modules/tenants/tenant-config.routes.js:36-41`: `PATCH /tenant-config/:tenantId` pasa por
  `verifyToken` + `requirePermission(CONFIGURACION)`. Eso verifica que el usuario es
  admin **de su tenant** (`modules/auth/permission.middleware.js:21-24`, con `req.tenantId` del JWT).
- `modules/tenants/tenant-config.controller.js:25-40` usa `req.params.tenantId`, no `req.tenantId`.
  `modules/tenants/tenant-config.service.js:134` solo verifica que el tenant exista.
- **Consecuencia:** el admin de `pastaia` puede hacer
  `PATCH /tenant-config/<id de otro tenant>` y cambiar su nombre, su WhatsApp, su modo de
  tienda, **sus credenciales de Cloudinary y de WhatsApp** (los campos se cifran, pero se
  pisan). Lo mismo vale para `/logo` (`:44-60`).
- Igual en `modules/tenants/tenant-attributes.routes.js:30-36` + `modules/tenants/tenant-attributes.controller.js:20-24`:
  se puede cargar el catálogo de atributos (one-time) de otro tenant y bloquearle el
  onboarding.
- `tests/isolation-mutations.test.js` no cubre estos dos recursos;
  `tests/tenant-config.test.js:151` siempre usa la cookie del mismo tenant.
- **Fix (½ día):** en las 6 rutas, ignorar el parámetro y usar `req.tenantId`; o devolver
  403 si `Number(req.params.tenantId) !== req.tenantId`. Agregar los dos casos a
  `isolation-mutations.test.js`. El `GET` público (`modules/tenants/tenant-config.routes.js:29-34`)
  devuelve solo `TENANT_CONFIG_PUBLIC_SELECT` y está bien.

### d2. ALTO — Auth del storefront y del panel mezcladas [V] — ✅ resuelto 2026-11-30

> **Resuelto.** Los 5 casos reproducidos con tests antes del fix. Storefront solo
> Bearer, login de tienda solo `CUSTOMER`, logout de tienda sin tocar `access_token`,
> `GET /store/orders/:id` siempre vista de cliente, reenvío del panel solo a cuentas del
> panel. Tests en `tests/store-panel-auth-separation.test.js`. Suite: 1403/1403.

| Problema | Dónde | Efecto |
|---|---|---|
| El storefront acepta la cookie del panel si no hay Bearer [R#1] | `modules/auth/auth.middleware.js:4-10` | Un admin con sesión abierta navegando su propia tienda queda "logueado" como cliente con rol ADMIN |
| `POST /store/auth/login` no filtra por rol [R#2] | `modules/auth/users.service.js:248-287` | Un ADMIN/STAFF obtiene un token de tienda con su rol |
| `GET /store/orders/:id` decide la vista por el rol **del JWT** | `modules/orders/orders.controller.js:554-566` | Combinado con lo anterior, un token de tienda de staff lee cualquier orden del tenant con datos de contacto. Mismo tenant, no cruza tenants |
| El logout de la tienda borra la cookie del panel | `modules/auth/store-auth.controller.js:115` | Cerrar sesión en la tienda desloguea el panel (si comparten dominio) |
| `resendVerification` del panel busca el email **sin tenant** | `modules/auth/auth.controller.js:188` → `modules/auth/users.service.js:377-384` (`findFirst({ where: { email } })`) | Con SMTP apagado no tiene efecto. Si se prende, reenvía al primer usuario con ese email de cualquier tenant |

**Fix:** `extractToken` solo Bearer; `loginForTenant` acepta solo `CUSTOMER`; la vista
staff de `getById` solo por la ruta del panel. Total ≈ 1 día con tests.

### d3. MEDIO — Aislamiento por disciplina, no por mecanismo [L, R#3]

No hay extensión de Prisma ni RLS. El patrón "leer con `tenantId`, escribir por `id`" se
respeta en todo lo que revisé (`modules/cart/cart.service.js`, `modules/catalog/categories/categories.service.js:256`,
`modules/_frozen/cash-register/use-cases/categories.js:66`, `services/orders/*`), pero d1 muestra
que el riesgo está en los **controllers** que eligen de dónde sacar el tenant. Para el MVP
alcanza con: regla escrita ("el tenant sale de `req.tenantId`, nunca de params/body") +
grep en CI de `req.params.tenantId` + extender `isolation-mutations.test.js`.

### d4. MEDIO — `Order` es un modelo "dios" [L]

`Order` tiene ~70 columnas y 7 índices que mezclan pago, revisión, archivo, caja y
despacho (`prisma/schema.prisma`, modelo `Order`). Funciona, pero cada módulo nuevo agregó
columnas en vez de una tabla propia. **No tocarlo para el MVP**; es lo primero a separar
si el proyecto sigue (despacho → tabla `OrderDelivery`).

### d5. Otros riesgos vigentes (resumen)

| Riesgo | Severidad para el MVP | Fuente |
|---|---|---|
| ~~Panel y tiendas comparten `ORIGINS`; con `https://*.dominio` cualquier subdominio de tienda puede operar el panel~~ | Resuelto 2026-12-12: los subdominios salen de `STORE_APP_URL` y entran solo a `/store`. Vuelve si alguien pone el comodín en `ORIGINS` | [R#42] |
| Plata en `Float` | Baja para un MVP (todo pasa por `roundMoney`) | [R#6] |
| Sin reserva de stock | Media | [R#26] |
| JWT sin revocación al cambiar password (mitigado: `requirePermission` relee rol e `isActive`) | Baja | [R#27] |
| `TZ` sin fijar en el contenedor | Media (afecta "hoy" de servicios y stats) | [R#34] |
| Backups en la misma máquina, sin restore probado | Alta para producción, irrelevante para la demo | [R#24] |
| ~~MercadoPago con **una sola cuenta de plataforma**; el webhook resuelve la orden sin tenant~~ | Resuelto 2026-12-10: cobro en la cuenta de cada comercio y webhook por tenant. Entra al MVP | — |
| Lecturas del panel sin permiso: `GET /products/:id`, `/products/options`, `/categories`, `/promos` solo piden `verifyToken` | Baja (un COURIER puede leer el catálogo de su tenant) | [L] `modules/catalog/products/products.routes.js:40,47`, `modules/catalog/categories/categories.routes.js:25,27`, `modules/catalog/discounts/discounts.routes.js:20,22` |

---

## e) Caja y delivery: qué tocan y cómo congelarlos

### Caja (POS)

| Enganche fuera de `services/cash-register/` | Archivo | Comportamiento con `cashRegisterEnabled=false` |
|---|---|---|
| Registrar cobros de órdenes en el arqueo | `modules/_frozen/cash-register/order-payments.js:15`, llamado desde `modules/orders/lib/complete.js:72` y `modules/orders/lib/payment-ledger.js` | **No hace nada**: corta en `:24-29` si el flag está apagado |
| Diferencias de rendición del cadete | `modules/orders/use-cases/settlement.js:13` | Solo se usa en delivery (también congelado) |
| Stats de "Caja" y cobros | `modules/stats/lib/money.js:2` (`summarizeMovements`) | Devuelve vacío; el panel de stats muestra la sección en cero |
| Alta de tenant siembra etiquetas de caja si el perfil la prende | `modules/auth/users.service.js:16`, `:155-157` | No corre si el perfil no la prende |
| **Archivado de órdenes** | `modules/_frozen/cash-register/use-cases/session.js:173` → `modules/orders/lib/archive.js:62` | **Nunca corre** (b4) |
| Rutas | `app.js:95` (`/cash-register`) | Siguen montadas |

### Delivery / despacho

| Enganche | Archivo | Comportamiento si no se usa |
|---|---|---|
| Costo de envío en el checkout | `modules/orders/lib/delivery-fee.js:8-9`, usado en `create.js` | Con `deliveryPricingEnabled=false` no cotiza ni exige coordenadas (`delivery-fee.js`, `assertDeliveryCoords`). `fulfillmentMethod: DELIVERY` sigue válido con fee nulo |
| Bloqueo de `COMPLETED` si la orden está en una vuelta | `modules/orders/use-cases/update-status.js:66` | Inofensivo: sin vueltas, `deliveryRunId` es null |
| Bloqueo de `CANCELLED` si ya se entregó | `update-status.js:76` | Inofensivo |
| Estado de entrega derivado | `modules/orders/lib/delivery-state.js`, usado por `archive.js:4` y `settlement.js` | Solo lectura |
| Rutas | `app.js:96-99` (`/delivery`, `/couriers`, `/delivery-runs`, `/me`), `modules/orders/orders.routes.js:149-214` (`/:id/dispatch`, `/:id/delivery/*`, `/:id/location`), `modules/storefront/store.routes.js:40` (`/store/delivery`) | Siguen montadas |
| Rol `COURIER` y permisos `despacho`, `repartidores`, `mis-envios` | `modules/auth/lib/permissions.js:17-18`, `:28`, `:49` | Visibles en el panel |

### Cómo aislarlos sin romper nada

1. **Datos:** dejar `cashRegisterEnabled=false` y `deliveryPricingEnabled=false` en todos
   los tenants (`node prisma/set-cash-register.js <slug> off`,
   `prisma/set-delivery-pricing.js`). Ya es el default del schema.
2. **Rutas:** reusar el patrón que ya existe para los módulos beta (`shared/middleware/betaModules.js`,
   montado en `app.js:102-103`). Un `requireFrozenModules` (o el mismo
   `requireBetaModules`) delante de `/cash-register`, `/delivery`, `/couriers`,
   `/delivery-runs`, `/me` y `/store/delivery`; y en `modules/orders/orders.routes.js` delante de
   `/:id/dispatch`, `/:id/delivery/*` y `/:id/location`. Responde 404 `MODULE_DISABLED`.
3. **Permisos:** sacar `despacho`, `repartidores`, `caja`, `caja:configurar` y
   `mis-envios` de lo que devuelve `/auth/me` mientras el módulo esté congelado, para que
   el panel oculte el menú sin tocar el front más que su lectura de permisos.
4. **Archivado:** desacoplar `archiveTerminalOrders` de la caja con un endpoint o un corte
   por fecha (por ejemplo, archivar terminadas de más de 7 días al listar). Es lo único que
   el MVP **pierde** al congelar caja.
> **Hecho 2026-12-01 (tarea 8).** Flag de entorno `CASH_DELIVERY_MODULES` (apagado por
> defecto; `.env.test` lo prende): apaga `/cash-register`, `/couriers`, `/delivery-runs`,
> `/me` y las acciones de despacho de `/orders` (404 `MODULE_DISABLED`), saca sus permisos
> de `permissionsOf` (login y `/auth/me`) y hace que la caja no cuente aunque el tenant la
> tenga prendida (`shared/domain/cash-register.js`). Eso reemplaza el paso 1: no hace falta tocar
> datos, y sin ese corte un tenant con caja prendida no podía cobrar (nadie puede abrir
> turno). La tarifa de envío (`/delivery`, `/store/delivery`) no se congela: la usa el
> checkout de la tienda. Test: `tests/frozen-modules.test.js`.

5. **No borrar** migraciones, modelos ni tests de caja/delivery: los tests siguen
   corriendo (llaman a los services directo) y protegen el código para cuando se
   descongele.

---

## f) Recomendación: terminar con el código actual

**Terminar, no rehacer.** Motivos:

| A favor de terminar | Dato |
|---|---|
| Hay red de seguridad | 97 archivos de tests de integración contra DB real, incluidos aislamiento entre tenants y el checkout de invitado |
| El núcleo tiene una sola fuente de verdad | Precio: `pricing.js:52`. Transiciones: `state.js:28`. Permisos: `modules/auth/lib/permissions.js`. Estados: `statuses.js:45` |
| El código muerto es marginal | 11 archivos en ~550, ninguno del núcleo |
| Los problemas son puntuales | d1 son 6 rutas; d2 son 3 funciones; b1 es un endpoint |
| Ya tiene tenants reales cargados | Seeds de `mesa-dulce`, `maikai`, `punto-healthy` y `pastaia` (este último en producción) |

Rehacer "solo el núcleo" (catálogo + carrito + órdenes) significa reescribir
`services/orders/` (~5 000 líneas con sus reglas de seña, combos, servicios y promos) y
volver a validar todo lo que hoy cubren los tests. No entra en 4 semanas y el resultado
sería el mismo diseño con menos casos cubiertos.

**Lo que sí conviene:** que la deuda deje de crecer. Congelar módulos en vez de sumar,
arreglar el linter para que vuelva a correr y no agregar columnas a `Order`.

---

## g) Plan de MVP (4 semanas, 17 días estimados)

Días de trabajo efectivos (1 día ≈ 4–6 h). Cada tarea tiene criterio de "hecho". El orden
importa: seguridad y herramientas primero, porque todo lo demás se apoya en los tests.

### Semana 1 — Base confiable (4,5 días)

| # | Tarea | Días | Hecho cuando |
|---|---|---|---|
| 1 ✅ | Levantar Postgres/Redis de test y correr `pnpm test` completo. Anotar los tests rotos | 0,5 | Se sabe qué tests pasan; los rojos tienen issue |
| 2 ✅ | Arreglar d1: tenant de `req.tenantId` en `tenant-config` y `tenant-attributes` + tests de aislamiento | 0,5 | `isolation-mutations.test.js` cubre los dos recursos y pasa |
| 3 ✅ | Arreglar d2: `extractToken` solo Bearer, login de tienda solo `CUSTOMER`, logout de tienda sin tocar `access_token`, `resendVerification` con tenant | 1 | Tests nuevos para cada caso |
| 4 ✅ | Lint que corra: `eslint.config.js` flat con reglas de código muerto (no estilo) + script `pnpm lint`. Quitar `standard` | 0,5 | `pnpm lint` en 0 errores |
| 5 ✅ | Limpieza de §a: borrar los 11 archivos, quitar `export` sin uso, quitar `morgan`, `@types/pg`, `tsx`; BOMs y encoding de `modules/payments/mercadopago.service.js` | 1 | knip `--production` sin archivos sin uso; tests verdes |
| 6 ✅ | Fijar `TZ` en el contenedor [R#34] | 0,5 | `date` dentro del contenedor da hora de Argentina |
| 7 | Buffer | 0,5 | — |

### Semana 2 — Congelar y cerrar el flujo de compra (4,5 días)

| # | Tarea | Días | Hecho cuando |
|---|---|---|---|
| 8 ✅ | Congelar caja y delivery (§e pasos 1–3) | 1 | Las rutas congeladas devuelven 404 `MODULE_DISABLED`; `/auth/me` no lista esos permisos; tests verdes |
| 9 ✅ | Archivado sin caja (§e paso 4) | 1 | Las órdenes terminadas viejas salen del tablero sin cerrar caja |
| 10 ✅ | `GET /store/cart` devuelve `total` calculado con `previewCartTotal`/`priceItems`; borrar la fórmula de promo del controller (b1) | 1 | Test: total del carrito == total de la orden creada, con promo activa |
| 11 ✅ | Validar fecha+hora de turnos también en el checkout [R#44] | 0,5 | Test con turno vencido → 409 |
| 12 | Front: mostrar el total del server, ocultar despacho/caja (otro repo) | 1 | Flujo completo en la tienda sin sumar en el cliente |

### Semana 3 — Admin básico y bordes (4 días)

| # | Tarea | Días | Hecho cuando |
|---|---|---|---|
| 13 ✅ | Desmontar `/cart` del panel si el front no lo usa (b3) | 0,5 | Grep en el front sin llamadas; ruta fuera de `app.js` |
| 14 ✅ | Lecturas del panel con permiso (`catalogo`/`ordenes`) en productos, categorías y promos | 0,5 | Un COURIER recibe 403 |
| 15 ✅ | Cambio de tipo de producto con carritos vivos: 409 o limpieza [R#45]. Hecho 2026-12-02: limpieza de las líneas del producto y de los combos que lo llevan (`modules/catalog/products/use-cases/edit.js`) | 1 | Test: `tests/product-type-change-carts.test.js` |
| 16 ✅ | Revisar en el panel el ciclo completo de una orden de tienda: destrabar la plata si hace falta → preparar (acepta la orden) → lista → entregada, con seña y sin seña. Hecho 2026-12-03 | 1 | Checklist E2E manual en `docs/CHECKLIST-CICLO-ORDEN.md`; versión automática en `tests/order-cycle-e2e.test.js` |
| 17 | Buffer | 1 | — |

### Semana 4 — Demo y portfolio (4 días)

| # | Tarea | Días | Hecho cuando |
|---|---|---|---|
| 18 ✅ | (Seed listo 2026-12-03: `pnpm seed:demo`, ver DEPLOY §7; la URL pública sale con la 20.) Tenant demo con datos lindos (seed propio, **no** `pnpm seed` que hace TRUNCATE) y usuario admin de solo-demo | 1 | URL pública de tienda y panel con credenciales de demo |
| 19 ✅ | (README nuevo 2026-12-04; la URL y credenciales de la demo se completan con la 20.) README de portfolio: qué es, stack, diagrama (copiar de ARCHITECTURE §9), decisiones (multi-tenant por slug, precio server-side, módulos congelados) | 1 | README nuevo |
| 20 ✅ | (Hecho 2026-12-05: deploy desde cero en mica, backend en el 3002, demo con reset nocturno; compra de invitado → COMPLETED por HTTPS y 403 del modo demo verificados. Falta la URL del front.) Deploy y smoke test en producción (skill `deploy`) | 1 | `/health` OK, compra de punta a punta en la demo |
| 21 | Buffer final | 1 | — |

**Total: 17 días** + buffers incluidos. Si algo se atrasa, se cae en este orden: 15, 13,
14, 11. Las tareas 1–3, 8, 10 y 18–20 no se negocian.

### Fuera del MVP (no tocar)

Caja, delivery, mostrador, MercadoPago, movimientos MP, bot de WhatsApp, chat LLM,
sugerencias de contenido, page-spec, separar `Order`, pasar plata a `Decimal`, RLS.
