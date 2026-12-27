---
tags: [servicio, dominio/tenant-config]
estado: estable
ultima-revision: 2026-09-02
lado: backend
---

# TenantConfig

## Propósito
Configuración de marca/operación por tenant: branding, contacto, redes, SEO, políticas legales,
moneda/locale, comportamiento de catálogo/carrito, seña/depósito y credenciales de WhatsApp Business.
Es 1-1 con `Tenant` y alimenta tanto el panel admin como el `GET /store/config` público del storefront.

## Modelo de datos
Fuente: `prisma/schema.prisma` (modelo `TenantConfig`, relación 1-1 con `Tenant`).

Campos por grupo:
- **Branding/contacto**: `storeName`, `storeDescription`, `storeTagline`, `logoUrl`/`logoPublicId`
  (Cloudinary, gestionados aparte — ver abajo), `contactEmail`, `contactPhone`, `contactAddress`.
- **Redes**: `socialInstagram`, `socialTiktok`, `socialFacebook`, `socialTwitter`, `socialYoutube`,
  `socialPinterest`, `socialWhatsapp`.
- **WhatsApp Business (Graph API)**: `whatsappPhoneNumberId` (único, dígitos), `whatsappAccessToken`
  (cifrado en reposo, ver Reglas de negocio).
- **Cuenta de Cloudinary del cliente**: `cloudinaryCloudName`, `cloudinaryApiKey`,
  `cloudinaryApiSecret` (las dos últimas cifradas en reposo). Van las tres o ninguna; en `null`
  se usa la cuenta global de env. Ver [[Cloudinary por tenant]].
- **Cuenta de Mercado Pago del cliente** (2026-10-01): `mercadoPagoAccessToken` va cifrado.
  `mercadoPagoUserId` lo escribe el server y sí vuelve en el GET. Sirve para **leer** las
  transferencias que entran al alias, no para cobrar. Van los dos o ninguno (CHECK). No hay fallback
  a la cuenta global. Ver [[Movimientos]].
- **Cobro online** (2026-12-15): `mercadoPagoCheckoutEnabled` (default `false`), lo edita el comercio y
  decide si la tienda ofrece Mercado Pago con esa misma cuenta. Ver [[MercadoPago]].
- **SEO**: `seoTitle`, `seoDescription`.
- **Políticas**: `shippingPolicy`, `returnsPolicy`, `privacyPolicy` (texto libre largo).
- **Operación**: `currency` (default `"ARS"`), `locale` (default `"es-AR"`), `showOutOfStock`
  (default `false`). Apagado, `GET /store/products` (listado y destacados) no devuelve los PRODUCTO sin
  ninguna variante activa con stock. El detalle por id los sigue devolviendo, y no aplica a COMBO,
  SERVICIO ni a las tiendas con `storeMode: "MENU"`.
- `allowCartGuest`, `productVariantsEnabled` y `seoKeywords` se borraron el 2026-12-01 (migración
  `20261201120000_tenant_config_drop_unused`): no tenían efecto. Si un producto tiene más de una
  variante, se muestra el selector; si solo tiene la default, no.
- **Flujo de venta** (los que NO edita el tenant, ver más abajo):
  `storeMode` (`"SHOP"` | `"MENU"`, default `"SHOP"`), `paymentMethodsEnabled` (array de
  `OrderPaymentMethod`, default `[CASH, TRANSFER, MIXED]`),
  `fulfillmentMethodsEnabled` (array de `FulfillmentMethod`, default `[DELIVERY, PICKUP]`),
  `depositEnabled` (default `false`), `depositPercentage` (default `50`) — ver [[Órdenes]] →
  "Flujo de seña / pedidos del bot".
  - **`storeMode`** (2026-08-04) dice si la tienda **se compra o se lee**: en `MENU` el catálogo es
    una carta —restó, cafetería— y el storefront no monta carrito ni `/checkout`. Es el más
    drástico del bloque y por eso el que más razón tiene de no ser del tenant: un admin que se lo
    prendiera solo se quedaría sin ventas sin entender por qué. Enum cerrado con CHECK en la
    migración, no en el schema de Prisma, igual que `customerPhoneMode`. Ver
    [[Perfiles de flujo de venta]] (perfil `carta`) y [[maikai]], el primero cargado entero.
  - **En `MENU`, `paymentMethodsEnabled` y `fulfillmentMethodsEnabled` quedan poblados a
    propósito**: no gobiernan nada ahí, y vaciarlos obligaría a `OrderModel.create` a distinguir
    "sin métodos habilitados" de "no vende". El campo que dice qué es el tenant es uno solo.
  - **El backend lo aplica desde 2026-08-07**, y solo sobre el storefront: `/store/cart` y
    `/store/orders` responden **404 `STORE_MODE_MENU`** (`modules/storefront/store-mode.middleware.js`, montado en
    `modules/storefront/store.routes.js`), y `OrderModel.create` repite el chequeo para `origin: "STORE"` por
    si mañana alguien monta otra ruta sobre ese service. **El mostrador del admin
    (`POST /orders`) y los borradores del bot siguen funcionando**: en modo carta el pedido se
    cierra por fuera —WhatsApp, mostrador—, así que impedirle al local registrar su propia venta
    sería romperle la [[Caja]], no protegerlo.
- **Envío por distancia** (2026-09-02): `deliveryPricingEnabled` (default `false`, NO lo edita el
  tenant — misma clase que `storeMode`: prenderlo sin escalones cargados deja toda dirección fuera
  de zona) + cuatro parámetros que SÍ edita el tenant porque solo cambian el precio, nunca si la
  venta se puede hacer: `deliveryOriginLat`/`deliveryOriginLng` (dónde está el local; van las dos
  juntas o ninguna, CHECK en la migración), `deliveryDistanceFactor` (default `1.3`, corrige la
  línea recta de haversine a la calle real), `deliveryFreeFrom` (envío gratis desde tanto de
  mercadería, `null` = sin bonificación). Se prende/apaga con
  `node prisma/set-delivery-pricing.js <slug> on|off` (exige origen y al menos un `DeliveryTier`
  cargados). Ver [[Órdenes]] → "Envío por escalones de distancia + despacho a repartidores".
- **Envío por zonas** (2026-12-26): `deliveryZonesEnabled` (default `false`) lo edita el tenant, pero
  solo se prende con alguna zona cargada. Ver [[Zonas de envío]].
- **Caja**: `cashRegisterEnabled` (default de columna `false`) — habilita el módulo de [[Caja]]. **No
  lo edita el tenant**: prendido, cobrar sin turno abierto falla, así que es de la misma clase que los
  cuatro de arriba. Desde 2026-08-20 **es parte del perfil** y los perfiles de tienda lo traen en
  `true`, así que un tenant nuevo que vende nace con caja; reaplicar un perfil solo puede prenderla,
  nunca apagarla (ver [[Perfiles de flujo de venta]]). Para apagarla, `node
  prisma/set-cash-register.js <slug> off`.
- **Horario de los turnos de caja**: `cashShiftStarts` (`Json?`, default `null`) —
  `{ "morning": "06:00", "afternoon": "13:00", "night": "20:00" }`: a qué hora **arranca** cada
  turno. `null` = esos mismos defaults. **Lo edita el tenant**: solo decide qué turno viene
  presugerido al abrir la caja (matutino / vespertino / nocturno), no abre turnos ni bloquea cobros.
  Tres horas de inicio y no rangos, así el día se parte en tres sin solapes posibles; lo único que se
  rechaza es que dos arranquen a la misma hora. Ver [[Caja]] → "El turno tiene nombre".
- **Tiempos de entrega (SLA del tablero)**: `orderSlaTargets` (`Json?`, default `null`) — minutos
  por código de estado, `{ "NEW": { "warn": 5, "late": 10 }, "PROCESSING": { "warn": 20,
  "late": 35 } }`. Deciden el color del badge de tiempo de cada card en el tablero de órdenes del
  admin. **Lo edita el tenant**, a diferencia de los campos de flujo de venta. Ver "El semáforo del
  tablero" más abajo y [[Órdenes]].

## Reglas de negocio / invariantes

> [!important] Dos clases de campo: los del tenant y los nuestros (2026-07-29)
> El flujo de venta —`paymentMethodsEnabled`, `fulfillmentMethodsEnabled`, `depositEnabled`,
> `depositPercentage`— más `cashRegisterEnabled` **los configuramos nosotros**. Deciden cuándo una
> orden puede producirse y cuánta plata se exige antes: si el tenant los cambiara, un pedido tomado
> la semana pasada podría dejar de poder producirse porque alguien apagó un método de pago, o un
> cobro dejaría de impactar en el arqueo sin que nadie se enterara. Todo lo demás (branding, tema,
> SEO, políticas, contacto, y las perillas de UX `showOutOfStock`/
> `customerPhoneMode`) sigue siendo del tenant — igual que las **etiquetas de caja**
> (`CashCategory`), que son su taxonomía y no una regla de plata.
>
> **El mecanismo es el schema Zod, no el rol.** `PATCH /tenant-config/:tenantId` corre con
> `requireRole(["ADMIN"])`, y ese ADMIN es el del propio tenant — el rol no alcanza para
> distinguirlo de nosotros. Lo que bloquea es que el campo **no esté en
> `updateTenantConfigObject`**. Están listados en `READONLY_TENANT_CONFIG_FIELDS`, y el `PATCH` los
> rechaza con un 400 explícito en vez de dejar que Zod los descarte: un
> `PATCH { storeName, depositEnabled }` que devolviera 200 habiendo tirado la seña a la basura es
> justo el bug de "persiste pero no se refleja" que este módulo evita en otros lados. Para eso el
> objeto es `.passthrough()` — Zod descarta las claves desconocidas *antes* de los refinements, así
> que sin eso el chequeo nunca vería el campo. No se usó `.strict()` porque rompería a cualquier
> panel que haga `PATCH` del payload completo del `GET` (que incluye `id` y `logoUrl`).
>
> **Se leen igual**: `TENANT_CONFIG_PUBLIC_SELECT` mergea las dos listas, porque el storefront
> necesita `paymentMethodsEnabled` para pintar solo los métodos que el tenant acepta, y el panel
> necesita `cashRegisterEnabled` para saber si mostrar el módulo de caja.
>
> **Cómo se setean**: con un perfil de `modules/tenants/lib/tenant-profiles.js` al crear el tenant
> (`UserModel.register` acepta un `profile`, default `estandar`), y después a mano con
> `node prisma/set-tenant-profile.js <slug> <perfil>`. La caja va por su propio script
> (`prisma/set-cash-register.js`) y **no** por el perfil, para que reaplicar un perfil no apague la
> caja de quien la tenga prendida. No hay endpoint HTTP a propósito: cualquier ruta con
> `requireRole(["ADMIN"])` se la puede pegar el admin del tenant.

Los tres perfiles (`estandar` / `contraentrega` / `produccion-por-sena`), cómo se aplican y cómo
agregar uno están en **[[Perfiles de flujo de venta]]**. Acá alcanza con saber que los cuatro campos
existen, que el tenant no los escribe, y que el default (`estandar`) coincide exactamente con los
`@default()` de las columnas — hay un test que lo verifica leyendo `schema.prisma`.

> [!note] Whitelist derivada del schema Zod (corregido, commit `85f0013`, 2026-07-17)
> `modules/tenants/tenant-config.controller.js:update` ya **no** destructura campo por campo: itera
> `UPDATABLE_TENANT_CONFIG_FIELDS` (exportado desde `modules/tenants/tenant-config.schema.js:203-205` como
> `Object.keys(updateTenantConfigObject.shape)`) y copia a `data` solo los campos presentes en
> `req.body`. Lo mismo aplica del lado de lectura: `TENANT_CONFIG_PUBLIC_SELECT`
> (`modules/tenants/tenant-config.service.js`) también se deriva de `UPDATABLE_TENANT_CONFIG_FIELDS` (menos los de
> `SECRET_TENANT_CONFIG_FIELDS`, excluidos a propósito). Agregar un campo nuevo hoy exige tocar **dos**
> lugares: el modelo Prisma + migración, y `modules/tenants/tenant-config.schema.js` — ya no existe un
> tercer lugar (whitelist del controller o `select` a mano) que se pueda olvidar; el campo aparece
> automáticamente tanto en la escritura como en la respuesta de lectura. Al momento de esta revisión
> el schema tiene 28 campos actualizables.

- **`logoUrl`/`logoPublicId` están fuera del whitelist de `update`**: se gestionan por endpoints
  dedicados (`PATCH /:tenantId/logo`, `DELETE /:tenantId/logo`) que suben/borran en Cloudinary y hacen
  su propio `upsert`. `PATCH /:tenantId` normal no puede tocar el logo.
- **Los campos de `SECRET_TENANT_CONFIG_FIELDS` se cifran en reposo** (AES-256-GCM vía [[Crypto]])
  antes de persistir y **nunca se devuelven** en ninguna respuesta de la API: hoy son
  `whatsappAccessToken`, `cloudinaryApiKey`, `cloudinaryApiSecret` y `mercadoPagoAccessToken`. La lista es una sola y la
  consume el servicio para las dos cosas —cifrar al escribir, excluir del `select`—, así que un
  secreto nuevo queda cubierto en ambos lados por agregarlo ahí. `null` explícito desconecta
  (vuelve al token / la cuenta global de `env`); no confundir con "no enviar el campo" (que lo deja
  como está).
- **El token de Mercado Pago se valida contra MP al guardarlo** (`GET /users/me`,
  `shared/infra/mercadopago-account.js`). Si MP lo rechaza, da `400 MERCADOPAGO_TOKEN_INVALID`; esa es la Public
  Key pegada en lugar del Access Token. Si es de un usuario de prueba, da `400 MERCADOPAGO_TEST_ACCOUNT`:
  esas cuentas no ven plata real y la bandeja quedaría vacía sin explicación. Si sale bien, se guarda
  el `id` de la cuenta en `mercadoPagoUserId`.
- **Las credenciales de Cloudinary se validan contra el proveedor al guardarlas** (`api.ping`): un
  `api_secret` mal pegado da `400 CLOUDINARY_CREDENTIALS_INVALID` y no se persiste nada. Y van las
  **tres juntas** (CHECK en la DB + `superRefine`): media credencial es un tenant que sube a ningún
  lado. Ver [[Cloudinary por tenant]].
- **`update` es un `upsert`**: si el tenant no tenía config todavía, el primer PATCH la crea.
- **Solo `ADMIN`** puede `PATCH`/subir o borrar logo. `GET /:tenantId` (admin) usa `attachUser` (no
  fuerza rol — auth opcional); `GET /store/config` (storefront) **no tiene auth alguna**, es
  completamente público — ambos devuelven el mismo `select`, que ya excluye el token.
- **`updateTenantConfig` (schema) exige al menos un campo definido** (`.refine`) — un PATCH vacío se
  rechaza en la capa de validación, antes de llegar al controller/whitelist.
- **Cache**: `TenantConfigModel.get` cachea 600s (`wrap`, key `t<tenantId>:config`); toda escritura
  (`update`, `uploadLogo`, `deleteLogo`) invalida esa key.

### El semáforo del tablero: `orderSlaTargets` (2026-08-24)

Cuánto tiempo tolera el negocio que una orden se quede en cada estado, en minutos enteros e
indexado por código de estado ([[Órdenes]] → "Catálogo de estados"):

```json
{ "NEW": { "warn": 5, "late": 10 }, "PROCESSING": { "warn": 20, "late": 35 } }
```

`warn` es cuándo la card se pone naranja, `late` cuándo se pone roja. Lo consume el tablero del
admin, que ya trae el cálculo y el badge; hasta acá no tenía de dónde sacar los umbrales.

- **Es un mapa parcial, y el default es no pintar nada.** `null` o `{}` = este tenant no configuró
  semáforo y el tablero sale neutro. Un estado **ausente** del mapa tampoco se pinta: el semáforo se
  prende donde el tenant lo pidió, no en todo el tablero por defecto. Por eso la migración no lleva
  default ni backfill — todos los tenants existentes quedan neutros, que es lo correcto.
- **Lo edita el tenant**, a diferencia del flujo de venta: es su tolerancia
  operativa, cambia con la temporada, y un umbral mal puesto **no traba ninguna venta** — solo
  cambia un color. Va por el `PATCH /tenant-config/:tenantId` de siempre, no por un endpoint propio.
- **Las claves se validan contra `ORDER_STATUS_CODES`** (`modules/orders/lib/statuses.js`, la misma fuente
  que sirve `GET /order-statuses`): un código que no existe se rechaza con 400 en vez de guardarse y
  no pintar nunca nada. Se aceptan los cinco, incluidos los terminales.
- **`warn < late`** es invariante del umbral, con `.strict()` sobre el objeto: una clave desconocida
  se rechaza en vez de guardarse como basura que después nadie lee.
- **Cuidado con el `null`**: es un campo `Json?`, así que está en `JSON_NULLABLE_FIELDS`
  (`modules/tenants/tenant-config.service.js`) para que limpiar los umbrales escriba `Prisma.DbNull` y no el
  *valor* JSON `null`. Sin eso se viola el CHECK `TenantConfig_order_sla_targets_object_check` y el
  PATCH devuelve 500 — el mismo bug que ya se comió `themeSections`.
- **No se usa `z.record(z.enum(...))`**: en Zod 4 un record con clave enum exige que estén **todas**
  las claves, así que guardar solo `NEW` fallaría pidiendo los otros cuatro. Es la misma trampa
  documentada en `themeSections`.

El reloj contra el que se miden estos umbrales **no** es `createdAt`: es `statusChangedAt`, que el
listado del backoffice devuelve por fila. Ver [[Órdenes]] → "Endpoints".

## Endpoints

### `modules/tenants/tenant-config.routes.js` (montado en `/tenant-config`)

| Método | Ruta | Qué hace | Auth / rol |
| --- | --- | --- | --- |
| GET | `/:tenantId` | Devuelve la config (404 `TENANT_CONFIG_NOT_FOUND` si el tenant no tiene) | `attachUser` (auth opcional, no exige rol) |
| PATCH | `/:tenantId` | Actualiza campos (whitelist, ver arriba); upsert si no existía | `ADMIN` |
| PATCH | `/:tenantId/logo` | Sube/reemplaza logo (multipart → Cloudinary), borra el anterior | `ADMIN` |
| DELETE | `/:tenantId/logo` | Borra logo actual (404 `NO_LOGO_TO_DELETE` si no tiene) | `ADMIN` |

### Storefront — `modules/tenants/store-config.routes.js` (montado en `/store/config`)

| Método | Ruta | Qué hace | Auth |
| --- | --- | --- | --- |
| GET | `/` | Misma config, tenant resuelto por slug | **Público**, sin middleware de auth |

## Dependencias
- [[Crypto]] — cifra/descifra los `SECRET_TENANT_CONFIG_FIELDS`.
- [[Cloudinary por tenant]] — las tres credenciales que viven acá y cómo se resuelven en runtime.
- [[Almacenamiento de imágenes]] (Cloudinary) — logo.
- [[Redis y cache]] — cache de 600s con invalidación en cada escritura.
- [[Multi-tenancy]] — `tenantId` de ruta (admin) vs. resuelto por slug (storefront).
- Consumido por: [[Órdenes]] (los cuatro campos de flujo:
  métodos habilitados + `depositEnabled`/`depositPercentage`), [[Caja]] (`cashRegisterEnabled`, leído
  con un `findUnique` directo y **no** por el cache: de ese flag depende un guard),
  [[Sugerencias de contenido]] (branding para el prompt del LLM), [[WhatsApp]]
  (`whatsappPhoneNumberId`/`whatsappAccessToken`).

## Integraciones externas
- **Cloudinary** para el logo.
- **WhatsApp Business Graph API** — este servicio solo guarda las credenciales; el uso real está en
  [[WhatsApp]].

## Deuda técnica / cosas raras
Etiquetas por tipo de acción — ver convención en [[App]].

- `[resuelto]` El bug histórico de `select` desincronizado (campos que persistían pero no se
  reflejaban en la respuesta) y la whitelist manual del controller (campo nuevo olvidado = PATCH
  silenciosamente ignorado) quedaron eliminados estructuralmente por el refactor `85f0013` — ambos
  (`data` de escritura y `select` de lectura) se derivan hoy de la misma fuente
  (`UPDATABLE_TENANT_CONFIG_FIELDS`). Ver nota arriba.
- `[nota]` Los secretos fuera del `select` de respuesta son **intencionales** (nunca se exponen) —
  `TENANT_CONFIG_PUBLIC_SELECT` filtra `SECRET_TENANT_CONFIG_FIELDS` de
  `UPDATABLE_TENANT_CONFIG_FIELDS`. `cloudinaryCloudName` **no** está en esa lista y sí vuelve: no
  es secreto, y es lo que le permite al panel mostrar si el tenant tiene cuenta propia.
- `[nota]` Desde 2026-07-29 hay **dos** listas de campos, no una: `UPDATABLE_TENANT_CONFIG_FIELDS`
  (escritura + lectura) y `READONLY_TENANT_CONFIG_FIELDS` (solo lectura, el flujo de venta). Agregar un
  campo nuevo exige decidir en cuál va — si va en la de solo lectura, además hace falta una vía para
  setearlo (hoy hay dos: [[Perfiles de flujo de venta]] para los cuatro de venta y
  `prisma/set-cash-register.js` para el de [[Caja]]).
- `[riesgo]` `updateTenantConfigObject` **no** es `.strict()`, así que las claves desconocidas se
  descartan en silencio. Para el flujo de venta eso se cubrió con un rechazo explícito por campo, pero
  cualquier campo futuro que se saque del schema sin sumarlo a `READONLY_TENANT_CONFIG_FIELDS` vuelve a
  caer en el bug de "PATCH devuelve 200 y no guardó eso".

## Preguntas abiertas / mejoras candidatas
- ¿`GET /:tenantId` (admin, auth opcional vía `attachUser`) debería exigir al menos `verifyToken`? Hoy
  cualquiera con el `tenantId` numérico puede leer la config admin sin estar autenticado (aunque no
  incluye el token de WhatsApp).
