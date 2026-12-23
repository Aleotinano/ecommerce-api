# Omise API

API de una plataforma **multi-tenant** para comercios locales: cada comercio tiene su
tienda pública, su panel de administración y sus pedidos, sobre una sola base de datos.
Se diseñó con catálogos de comercios reales (pastas congeladas, viandas saludables,
pastelería, una carta de bar) y está desplegada en un server propio.

Este repo es **solo el backend**. La tienda y el panel son un front Next.js en otro
repo.

**Demo:** un comercio de ejemplo, un tostadero, con pedidos en todos los estados.
La API está en `https://api.omise.com.ar` (`GET /health`; la tienda con el
header `X-Tenant-Slug: demo`). Al panel se entra como invitado, sin contraseña
(`POST /auth/demo`): en la demo, Equipo y Configuración son de solo lectura, no se
suben archivos ni se cambian nombres o descripciones, las altas tienen un cupo
diario y todo vuelve a cero cada noche. La tienda y el panel visuales
salen con el deploy del front.

## Qué hace

- **Catálogo:** productos con variantes por atributos propios de cada comercio (peso,
  molienda, talle…), combos armables, categorías ordenables, promos por cantidad y
  servicios con turno.
- **Compra sin cuenta:** carrito de invitado con una cookie, checkout con nombre y
  teléfono, y un link de seguimiento del pedido. El comercio recibe el pedido por
  WhatsApp.
- **Ciclo de la orden:** Nueva → Preparando → Lista → Entregada. Una orden no pasa a
  preparación mientras falte la plata que el comercio pide: seña o transferencia sin
  confirmar. Al aceptarla se descuenta el stock (vuelve si se cancela); al entregar se
  registra el cobro de lo que falta en efectivo, y el saldo por transferencia tiene que
  estar confirmado.
- **Panel:** pedidos con los motivos de bloqueo calculados en el server, catálogo,
  configuración de la tienda (marca, métodos de pago y entrega, costos de envío) y
  equipo con roles fijos (Admin, Encargado, Cajero, Repartidor).

## Stack

| | |
|---|---|
| Runtime | Node 24, JavaScript ESM, sin build |
| HTTP | Express 5, helmet, rate limit en Redis |
| Datos | PostgreSQL + Prisma 7, Redis para cache y rate limit |
| Validación | Zod en cada request y en el `.env` |
| Auth | JWT en cookie httpOnly para el panel, argon2 para contraseñas |
| Imágenes | Cloudinary, con credenciales propias de cada comercio cifradas en la base |
| Tests | Vitest + supertest contra una base real: unos 1500 tests de integración |
| Deploy | Docker Compose en un server casero expuesto con un Cloudflare Tunnel en `api.omise.com.ar`; los fronts en Vercel |

## Flujo principal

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
  P->>DB: PROCESSING: descuenta stock / COMPLETED: sella cobro
  C->>S: GET /store/orders/track/:token
```

## Decisiones de diseño

**Multi-tenant por slug, en una base compartida.** La tienda resuelve el comercio por
subdominio o por el header `X-Tenant-Slug`; el panel, por el claim del JWT. Cada fila
de negocio lleva `tenantId`, y cada service lo recibe explícito y lo usa en la primera
lectura. No hay RLS ni filtro automático: es disciplina, y por eso hay tests de
aislamiento que intentan leer y modificar datos de otro comercio.
La cache de Redis también va separada por comercio.

**El precio se calcula solo en el server.** El front manda productos, variantes y
cantidades, nunca montos. Un único lugar (`modules/orders/lib/pricing.js`) arma el
precio de cada línea, con variantes, combos, promos y stock, y lo usan tanto el
checkout como la cotización del envío. Así el total que ve el cliente y el que se
cobra no pueden diferir.

**Recortar alcance en vez de mantenerlo a medias.** La app llegó a tener caja (POS),
despacho por vueltas con repartidores, MercadoPago, un bot de WhatsApp y un chat con
LLM. Para el cierre del MVP quedaron así:
- Caja y despacho, en `modules/_frozen`: congelados, apagados por comercio y sin
  cambios.
- El resto, en `modules/_beta`, detrás de un flag.
- MercadoPago, implementado pero sin credenciales en producción.

Siguen con tests, pero el producto que se mantiene es tienda → pedido → panel.

**Nada avanza solo.** Confirmar una transferencia no pasa la orden a preparación:
alguien del comercio la acepta, y queda registrado quién y cuándo. Los bloqueos
(seña o transferencia sin confirmar, falta la dirección) los calcula el server y el
panel solo los muestra.

**La API no cambia por accidente.** Un test de snapshot fija cada ruta con su cadena
de middlewares. Una reorganización que mueva una URL, un permiso o su orden falla ahí.

## Estructura

Monolito modular: un módulo por dominio en `modules/`, y lo compartido en `shared/`.
Dentro de cada módulo el flujo es routes → controller → service → Prisma, con el mismo
patrón de carpetas en todos.

```
modules/
  catalog/{products,categories,combos,discounts}  cart  orders  storefront
  auth  staff  tenants  payments  shipping  stats  addresses
  _frozen/{cash-register,dispatch}  _beta/{chat,whatsapp,page-spec,content-suggestions}
shared/{infra,storage,domain,utils,middleware,schemas,llm}
prisma/   schema, migraciones y un seed por comercio
tests/    integración contra la base de test
docs/     arquitectura, deploy, auditoría y plan
```

## Correrlo en local

Requisitos: Node 24, pnpm y Docker.

```bash
cp .env.example .env              # completar SECRET_JWT_KEY y SECRET_ENC_KEY
docker compose up -d postgres redis
pnpm install
pnpm exec prisma migrate deploy
pnpm seed:demo                    # crea el comercio demo e imprime la contraseña del admin
pnpm dev
```

La tienda se consulta con el header `X-Tenant-Slug: demo` (por ejemplo,
`GET /store/products`). El panel entra con `POST /auth/login` y el admin
`admin@demo.test`.

`pnpm seed` arma en cambio los datos de desarrollo de los tests: **borra toda la
base** antes de sembrar.

Para los tests hace falta un `.env.test` que apunte a una base `omise_test`. Después:

```bash
pnpm test
pnpm lint
```

## Documentación

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): mapa del código, modelo de datos,
  multi-tenancy, permisos y dónde vive cada regla de negocio.
- [docs/DEPLOY.md](docs/DEPLOY.md): cómo está desplegado y cómo se opera.
- [docs/AUDIT.md](docs/AUDIT.md): auditoría del código y plan de cierre del MVP.
- [CHANGELOG.md](CHANGELOG.md): versiones. Los commits siguen Conventional Commits con
  trailers de módulo y de cambio de API, validados por un hook
  (`scripts/checkit.js`).
