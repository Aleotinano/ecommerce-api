---
tags: [servicio, dominio/variantes]
estado: estable
ultima-revision: 2026-12-17
lado: backend
---

# Variantes

> [!note] Todo `PRODUCTO` tiene siempre ≥1 variante
> Desde el colapso de tipos ([[Productos]]), `Product.type` es `PRODUCTO | COMBO`. Todo `PRODUCTO`
> tiene **al menos una** `ProductVariant` (la principal, `isDefault=true`) — el precio y el stock
> viven SIEMPRE en la variante, nunca en columnas de `Product`. `COMBO` no tiene ninguna fila acá.

## Propósito
CRUD standalone de las variantes de un producto `PRODUCTO`: cada una es la unidad real de venta
(stock, precio propio, SKU único). Desde 2026-07-11 los ejes de variación son **atributos flexibles
por tenant** (ropa: color/talle; mesa dulce: sabor/tamaño) en lugar de las columnas fijas
`color`/`size`. Desde 2026-12-17 **cada categoría elige cuáles usa** (Pastaia: Pastas usa
Relleno y Caja; Acompañamientos, Sabor; Gaseosas, Tamaño), y el producto pide los de su categoría.

## Modelo de datos
Fuente: `prisma/schema.prisma` (modelos `ProductVariant`, `TenantAttribute`, `CategoryAttribute`,
enum `AttributeType`).

- **`ProductVariant`** — `tenantId`, `productId`, `attributes: Json = {}` (pares key→valor, ej.
  `{"color":"Rojo","talle":"M"}` o `{"sabor":"chocolate"}`), `hiddenAttributes: Json = {}` (valores
  que la categoría del producto ya no usa; ver «Atributos por categoría»), `price: Float` (**NOT NULL** — no hay
  fallback a `Product.price`), `stock: Int`, `sku` (único por `tenantId`, autogenerado),
  `img?`/`imgPublicId?`, `isActive=true`, `isDefault=false` (la "principal"; índice único parcial
  garantiza a lo sumo una por producto, solo en SQL — ver [[Productos]]).
- **`TenantAttribute`** — catálogo de atributos del tenant: `key` (slug estable en minúsculas,
  `^[a-z0-9_-]{1,30}$` — sin ñ; el label sí puede llevarla), `label` (display), `type: AttributeType`
  (`TEXT` | `COLOR` — el valor de un COLOR es su nombre; el tono está en la lista de la categoría), `position`
  (orden de display y de normalización). Único `(tenantId, key)`, cascade delete con el tenant.
- **`CategoryAttribute`** — `(categoryId, attributeId)`: qué atributos usa una categoría. Cascade
  con los dos lados. Migración `20261217120000_category_attributes` (sin backfill: los comercios
  existentes asignan desde la ficha de la categoría o desde su seed).

### El catálogo es editable (desde 2026-12-17)
Antes era un seteo one-time (`409 ATTRIBUTES_ALREADY_SET`). Ahora `PUT /tenant-attributes/:tenantId`
manda la **lista completa**: se suman atributos, se renombra el `label`, se reordena (`position` =
orden del array) y se quita uno. Lo que sigue fijo: `key` y `type` de un atributo existente
(`400 ATTRIBUTE_TYPE_IMMUTABLE`), porque los valores de las variantes se escriben por key. Quitar uno
que alguna categoría usa → `409 ATTRIBUTE_IN_USE` con `details: { key, categories }`; quitar uno sin
uso borra también sus valores (visibles o guardados) de todas las variantes del tenant. Máximo 12.
Un catálogo **vacío es un estado válido**.

### Atributos por categoría (desde 2026-12-17)
- Los atributos de una categoría son **los suyos más los de todas sus madres**: una subcategoría
  hereda y puede sumar, no quitar lo heredado.
- Un producto pide los de su categoría; **sin categoría, ninguno** (solo precio y stock). No hay
  excepciones por producto.
- **Nunca se borra un valor por cambiar de categoría.** Al mover un producto, al quitarle un
  atributo a una categoría o al cambiarle la madre, lo que deja de aplicar pasa de `attributes` a
  `hiddenAttributes`, y vuelve solo si el atributo vuelve a aplicar
  (`reconcileVariantAttributes`, `modules/catalog/categories/lib/attributes.js`). Como la tienda, el
  bot y MercadoPago leen solo `attributes`, no hubo que tocarlos.
- **Esconder valores pide confirmación**: mover un producto (`PATCH /products/:id`,
  `PATCH /products/:id/category`) o cambiar los atributos de una categoría sin `confirmHide: true`
  responde `409 ATTRIBUTE_VALUES_WILL_HIDE` con `details: { variants, products, collisions }`
  (`collisions` = productos donde dos variantes activas dejarían de distinguirse). Cambiar la
  madre de una categoría reacomoda sin preguntar.

> [!tip] Atributo = eje de elección, no descripción
> Un atributo existe solo si el cliente elige entre opciones del mismo producto (talle de una
> remera, porciones de una torta). "Chips de chocolate blanco" no es un atributo: es descripción del
> producto. Los valores deben ser cortos y repetibles — alimentan los filtros del storefront
> (`/store/products?attributes=…`) y la desambiguación del bot.

## Reglas de negocio / invariantes
- **Solo productos `type = PRODUCTO` admiten variantes**: `createVariant`/`editVariant` rechazan con
  `400 PRODUCT_IS_COMBO` si el producto es un combo (`modules/catalog/products/variants.service.js`).
- **`attributes` se valida contra el catálogo del tenant** en el service
  (`TenantAttributeModel.validateAttributes`, `modules/tenants/tenant-attributes.service.js`): toda key debe existir
  (`400 UNKNOWN_ATTRIBUTE`, con `details.validKeys`) y ser de la categoría del producto
  (`400 ATTRIBUTE_NOT_IN_CATEGORY`, con `details.validKeys`; lo pasan `createVariant`,
  `editVariant` y las variantes embebidas de create/edit vía `allowedKeys`), los valores se trimean (1–80 chars). El objeto se **normaliza**: keys
  en minúsculas y en el orden de `position` del catálogo — así el orden de inserción JSON es estable
  y downstream (título de MercadoPago, vistas del bot) puede usar `Object.values()` sin conocer el
  catálogo. Zod (`modules/catalog/products/variants.schema.js` + `modules/tenants/tenant-attributes.schema.js`) solo valida el
  shape; la semántica es del service porque depende del tenant.
- **El valor se guarda como está escrito en la lista de su categoría**: «ricota » queda «Ricota» si ya existe así, y uno
  nuevo se suma a la lista (`registerValues`). Ver [[Categorías]].
- **Un color nuevo necesita su tono**: va en `colors: { key: "#rrggbb" }`, al lado de `attributes`. Las respuestas traen
  `colors` en cada variante con el tono de su categoría (`attachVariantColors`): dos categorías pueden tener un «Rojo»
  distinto.
- **En `editVariant`, `attributes` reemplaza el objeto completo** (semántica PUT del campo, no merge
  por key).
- **La primera variante de un producto es automáticamente `isDefault`**; al borrar/desactivar la
  default con otras activas, se promueve la de menor id (`promoteNewDefault`).
- **No se puede borrar/desactivar la última variante activa** de un producto
  (`409 CANNOT_DELETE_LAST_VARIANT`) — lo dejaría invendible (no hay stock/precio de respaldo en
  `Product`).
- **SKU siempre autogenerado** (`generateUniqueVariantSku`), nunca provisto por el cliente.
- Scoping estricto por `tenantId` en toda query.

## Endpoints

### `modules/catalog/products/variants.routes.js` (montado en `/variants`)

| Método | Ruta | Qué hace | Auth / rol |
| --- | --- | --- | --- |
| GET | `/:productId` | Lista variantes del producto (`[]` si no tiene ninguna) | `ADMIN` / `STAFF` |
| POST | `/:productId` | Crea variante (multipart, imagen opcional); body con `attributes` objeto o JSON string | `ADMIN` / `STAFF` |
| PATCH | `/:productId/:id` | Edita campos + imagen; `requireBodyOrImage`; `attributes` reemplaza completo | `ADMIN` / `STAFF` |
| DELETE | `/:productId/:id` | Borra (con guarda de última variante) + imagen de Cloudinary | `ADMIN` / `STAFF` |

### `modules/tenants/tenant-attributes.routes.js` (montado en `/tenant-attributes`)

| Método | Ruta | Qué hace | Auth / rol |
| --- | --- | --- | --- |
| GET | `/:tenantId` | Catálogo ordenado por `position` → `{ attributes: [{ key, label, type, position, categoryCount }] }` | Público (`attachUser`) |
| PUT | `/:tenantId` | Lista completa: `{ attributes: [{ key, label, type? }] }` (0–12, `position` = orden del array). `409 ATTRIBUTE_IN_USE`, `400 ATTRIBUTE_TYPE_IMMUTABLE` | `ADMIN` |

La asignación a categorías vive en `PUT /categories/:id/attributes` — ver [[Categorías]]. Ese mismo
endpoint puede **crear** atributos (`newAttributes`, `ensureTenantAttributes` en
`tenant-attributes.service.js`): el panel los crea desde la ficha de la categoría y siguen siendo
del comercio, compartidos entre categorías. Los nombres se guardan normalizados (espacios
colapsados y primera letra en mayúscula, `attributeLabel` en `tenant-attributes.schema.js`).

El storefront no necesita endpoint propio: el catálogo (labels + tipos + valores en uso) viaja en
`GET /store/products/options` — ver [[Productos]].

## Dependencias
- [[Productos]] — el producto padre determina si admite variantes (`type = PRODUCTO`); las variantes
  embebidas en `POST/PATCH /products` pasan por la misma validación de atributos
  (`buildVariantsWithSku` en `modules/catalog/products/lib/variant-data.js`).
- [[Carrito]] y [[Órdenes]] — `variantId` en las líneas de tipo PRODUCTO; las respuestas exponen
  `attributes` de la variante (resuelto por join, no snapshot).
- [[Combos]] — un producto PRODUCTO puede ser componente permitido de un combo; la selección lleva
  `variantId`.
- [[Chat de tienda]] — las tools del bot filtran/desambiguan por `attributes` y usan los `label` del
  catálogo para hablar con el cliente.
- [[Redis y cache]] — el catálogo se cachea (`t<id>:attrs`, TTL 600s, incluye `categoryCount`);
  guardarlo o cambiar los atributos de una categoría invalida ese key, `prod:*` y `cat:*`.
- [[Categorías]] — cada categoría elige qué atributos usan sus productos.
- [[Almacenamiento de imágenes]] (Cloudinary) — imagen de variante.

## Integraciones externas
- **Cloudinary** para la imagen de variante.
- **MercadoPago** — el título del item se arma con `Object.values(variant.attributes)` en el orden
  del catálogo (`modules/payments/mercadopago.service.js:buildMpItemTitle`).

## Deuda técnica / cosas raras
Etiquetas por tipo de acción — ver convención en [[App]].

- `[nota]` La nota decía que editar una variante no invalidaba `prod:*`; al 2026-12-17 sí lo
  hace (`invalidateProductsCache` en create/edit/delete de `variants.service.js`).
- `[nota]` La normalización del orden de keys no sobrevive a `jsonb`: Postgres reordena las keys
  (por largo y después alfabético), así que `Object.values()` no sigue el `position` del catálogo
  en lo que vuelve de la base. Se nota en el seed de Pastaia, que «actualiza» las 72 variantes en
  cada corrida porque compara JSON por string. Preexistente; sin arreglar.
- `[nota]` El match del filtro JSON (`attributes: { path: [key], equals: value }`) es
  **case-sensitive** sobre el valor — mismo contrato que tenían las columnas. El bot en cambio
  matchea case-insensitive (`attributesMatch` en `modules/_beta/chat/tools.js`).

## Preguntas abiertas / mejoras candidatas
- ~~¿Permitir editar `label` del catálogo post-setup?~~ Hecho el 2026-12-17 (catálogo editable).
- ¿Tipo `SELECT` con `options` (valores permitidos cerrados) para catálogos más estrictos?
