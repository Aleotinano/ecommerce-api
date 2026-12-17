---
tags: [servicio, dominio/productos]
estado: estable
ultima-revision: 2026-07-22
lado: backend
---

# Productos

## Propósito
Catálogo de productos del tenant, con un **tipo explícito** (`Product.type`) que determina dónde vive
el stock/precio y qué datos aplican. Sostiene tanto el panel admin (`/products`, incluye inactivos)
como el storefront (`/store/products`, solo activos salvo `optionalStoreAuth` admin-preview).

## Modelo de datos
Fuente: `prisma/schema.prisma` (modelos `Product`, `ProductVariant`, enums `ProductType` y
`SaleUnit`).

- **`Product`** — `tenantId`, `name`, `description?`, `price: Float?` (**exclusivo de COMBO** — para
  PRODUCTO es siempre `null`, el precio vive en la variante default),
  `categoryId?`, `img?`/`imgPublicId?` (Cloudinary), `isActive=true`, `createdAt`.
  Relación `variants: ProductVariant[]`, `category?`, `contentSuggestions`, `cartItems`,
  `orderItems`.
- **`compareAtPrice`** se borró el 2026-12-01 (migración `20261201130000_product_drop_compare_at_price`): ningún front mostraba el precio tachado.
- **`saleUnit: SaleUnit`** (`UNIT | DOZEN | PACK | PORTION | KG | LITER | METER`, **NOT NULL**,
  default `UNIT`; migraciones `20260915120000_product_sale_unit` y
  `20260915140000_fractional_quantity`) — en qué unidad se vende. Define qué **significan**
  `ProductVariant.price` y el `quantity` de una línea: con `KG`, el precio de la variante es el
  precio del kilo y un `quantity = 1.5` son kilo y medio. Vive en `Product` y no en
  `ProductVariant` porque las variantes son presentaciones del MISMO producto y todas se pesan
  igual. Un **COMBO es siempre `UNIT`** (su precio es fijo por combo, no por kilo de combo): lo
  rechaza `modules/catalog/products/products.schema.js`, lo fuerza `ProductModel` y lo garantiza el CHECK
  `Product_combo_sale_unit_check`. Cambiar la unidad de un producto ya cargado **no convierte
  precio ni stock** — son datos cargados, no derivados, mismo criterio que `compareAtPrice`.
- **Una sola unidad canónica por dimensión.** No existe `GRAM`: medio kilo es `0.5` con `KG`. Tener
  las dos significaba que el mismo peso se escribía de dos formas ("1500 g" y "1,5 kg") y, con
  `quantity` entero, el sistema solo podía representar una — elegir cuál no tenía respuesta buena
  (en `KG` no se podía vender medio kilo; en `GRAM` el precio quedaba "$24 el gramo" y el carrito
  sumaba de a 1 gramo). La migración `20260915140000_fractional_quantity` eliminó `GRAM`,
  `MILLILITER` y `CENTIMETER`, y puso los decimales donde corresponden: en la cantidad.
- **Cantidad y stock son `Float`** (`CartItem.quantity`, `OrderItem.quantity`,
  `ProductVariant.stock`), pero **solo las unidades continuas** (`KG`, `LITER`, `METER`) admiten
  decimales — las que se cuentan siguen exigiendo entero. Esa regla depende del producto, no de la
  columna, así que no la puede cuidar la base ni Zod: la aplica el service
  (`assertValidQuantity` en `shared/domain/sale-unit.js`, llamada desde `priceItems` y desde el carrito).
  El tope de precisión es el gramo (`QUANTITY_DECIMALS = 3`).
- **`saleUnitStep`** — de a cuánto suma la UI (1 para lo que se cuenta, 0.25 para `KG`/`LITER`,
  0.1 para `METER`). Es una **pista de UI, no una regla**: el backend NO exige que la cantidad sea
  múltiplo del paso, porque una venta de mostrador de 1,37 kg salida de una balanza es legítima.
- **`type: ProductType`** (`PRODUCTO | COMBO | SERVICIO`, **NOT NULL**) — fuente única de verdad de
  qué forma tiene el producto. `SERVICIO` se sumó el 2026-10-01, ver [[Servicios]]; como un combo, es
  siempre `UNIT`. Colapsado desde los 3 valores originales (`UNIDAD`/`VARIANTE`/`COMBO`) — ver
  Deuda técnica.
- **`ProductVariant`** — ver [[Variantes]]: `attributes: Json = {}` (atributos del catálogo
  `TenantAttribute` que usa la categoría del producto, ej. `{"color":"#fff","talle":"M"}` o `{"sabor":"chocolate"}`),
  `price: Float` (NOT NULL), `stock: Int`, `sku` único por tenant, `isDefault` (la principal). Solo
  existen filas para productos `type = PRODUCTO`.

### Los dos tipos

| Tipo | Precio | Stock | `variants[]` | Uso típico |
| --- | --- | --- | --- | --- |
| **PRODUCTO** | por variante (`ProductVariant.price`; la default es el precio "de lista") | por variante | ≥1 (la default; más si hay ejes de elección reales) | cualquier producto vendible por sí mismo — simple (una sola variante, `attributes: {}`) o con opciones (talle, sabor…) |
| **COMBO** | `Product.price` (fijo) | sin stock propio, ver [[Combos]] | vacío | producto compuesto de otros productos |
| **SERVICIO** | por variante, como PRODUCTO | **sin stock** (`resolveProductStock` → `null`; la columna de la variante queda en 0) | ≥1, como PRODUCTO | un turno: cada línea del pedido lleva día, hora y para quién — ver [[Servicios]] |

> [!warning] El subtotal de una línea va SIEMPRE por `lineSubtotal`
> `shared/domain/price.js` expone `lineSubtotal(price, quantity)` = `roundMoney(price * quantity)`, y hay
> **nueve** sitios que lo usan: el total de la orden (`modules/orders/lib/pricing.js` — el
> único lugar donde se decide cuánto sale un pedido), cuatro respuestas de `modules/orders/orders.controller.js`,
> el Excel, dos acumuladores de estadísticas y el texto de WhatsApp. Mientras `quantity` fue entero
> daba igual y ninguno redondeaba; con cantidad fraccionada `24000 * 0.136` da
> `3264.0000000000005`, y si un solo sitio redondeara distinto que el total, los subtotales de una
> pantalla dejarían de sumar lo que se cobró. Dos tolerancias acompañan: `MONEY_EPS` en la
> comparación de envío gratis (`modules/shipping/lib/pricing.js`) y `QTY_EPS` en el escalón de promo
> (`modules/catalog/discounts/discounts.service.js`).

> [!note] `saleUnitLabel` y `saleUnitStep` son campos COMPUTADOS, no columnas
> `shared/infra/prisma.js` extiende el cliente (`$extends` → `result`) para que todo producto que salga de
> Prisma traiga `saleUnitLabel` ("kg", "u.") y `saleUnitStep` (1, 0.25) al lado de `saleUnit`,
> resueltos contra `SALE_UNIT_LABELS` y `SALE_UNIT_STEPS` de `shared/domain/sale-unit.js` — el único lugar donde el enum se vuelve palabra.
> Es el primer `$extends` del repo y existe para que las siete consultas que devuelven el catálogo
> —y la octava que se agregue— lo traigan sin que nadie se acuerde. **Dos cosas que no cubre**: un
> `select` explícito es una lista cerrada y hay que pedirle los dos campos a mano (ver
> `modules/catalog/products/variants.service.js`), y los payloads que se arman campo por campo usan `saleUnitLabel()` del
> helper (`modules/orders/orders.controller.js`, `modules/cart/cart.controller.js`, `modules/_beta/chat/tools.js`,
> `modules/orders/lib/whatsapp-link.js`). **Una regla nueva**: un producto leído por Prisma no se puede reusar como
> `data` de un write — `update({ data: { ...product } })` explota con "Unknown arg saleUnitLabel".

> [!note] Precio/stock efectivo
> `getProductPrice(variant, product)` y `resolveProductStock(product, variant)`
> (`shared/domain/price.js`) son la ÚNICA fuente de verdad para resolver precio/stock — branchean por
> `product.type`. Todo el código (órdenes, carrito, combos, stats, bot) pasa por estas dos funciones.
> Para PRODUCTO no hay fallback a `product.price`: la variante (default o elegida) siempre tiene
> precio propio. `resolveVariantForProduct` resuelve la default cuando no se eligió una.

## Reglas de negocio / invariantes
- **`type` es requerido al crear** (`POST /products`) y determina qué más es válido/requerido —
  validado tanto en `modules/catalog/products/products.schema.js` como en `ProductModel.create`:
  - `PRODUCTO` — tres vías de alta: `variants` vacío (**alta en 2 pasos**: producto "vacío" → agregar
    la variante principal después vía `/variants/:productId`); `variants` con al menos una (la
    primera queda `isDefault`); o **atajo de 1 paso**: `price`+`stock` sueltos a nivel raíz del body
    (sin mandar `variants[]`) para que el service arme automáticamente la variante default en el
    mismo request (`modules/catalog/products/use-cases/create.js`: `effectiveVariants = variants.length > 0 ? variants :
    price !== undefined ? [{ price, stock }] : []`; `modules/catalog/products/products.schema.js` lo documenta como
    "atajo de alta en 1 paso"). Las `attributes` de cada variante embebida (de cualquiera de las tres
    vías) se validan contra el catálogo del tenant (`buildVariantsWithSku` →
    `TenantAttributeModel.validateAttributes`, ver [[Variantes]]).
  - `COMBO` — exige `price` (`PRICE_REQUIRED`) y rango (`COMBO_RANGE_REQUIRED` si no hay reglas de
    categoría que lo deriven), rechaza `variants` (`VARIANTS_NOT_ALLOWED`). Ver [[Combos]].
- **Cambiar `type` en `PATCH /products/:id` dispara una transición** (`ProductModel.edit`): los datos
  que dejan de aplicar se **desactivan** (`isActive=false`), nunca se borran — por integridad de
  `OrderItem` históricos. `PRODUCTO → COMBO` desactiva las variantes (preservando `isDefault` para
  poder volver); `COMBO → PRODUCTO` reactiva la que era default si existía.
- **El cambio de `type` borra las líneas de carrito afectadas** (`removeCartLinesBrokenByTypeChange`
  en `modules/catalog/products/use-cases/edit.js`, en la misma transacción que el update): las del
  propio producto y las de combos que lo llevan en su `comboSelection`. Esas líneas guardan la forma
  del tipo viejo y el checkout las rechazaría (`SERVICE_BOOKING_NOT_ALLOWED` / `_REQUIRED`) sin que el
  cliente pueda arreglarlas. No se devuelve 409: los carritos de invitado abandonados nunca se vacían
  y trabarían el cambio para siempre. Test: `tests/product-type-change-carts.test.js`.
- **`categoryId` debe existir y pertenecer al tenant** (`ensureCategoryExists`) si se manda; si no,
  `404 CATEGORY_NOT_FOUND`. `null`/ausente deja el producto sin categoría.
- **SKU único por tenant**, autogenerado (`generateUniqueVariantSku` → `modules/catalog/products/lib/sku.js:generateSku`),
  reintenta hasta encontrar uno libre.
- **Filtro de catálogo por atributos** (`buildProductWhere` en `getAll`): el query param `attributes`
  (JSON URL-encodeado, ej. `?attributes={"talle":"M"}`) se traduce a filtros JSON path de Postgres
  sobre `ProductVariant.attributes` (match exacto por key/valor, case-sensitive). Solo matchea
  `PRODUCTO` (un combo no tiene atributos de variante); además recorta las `variants` incluidas en la
  respuesta a las que matchean. `minPrice`/`maxPrice` resuelve precio de variante para PRODUCTO y
  `Product.price` para COMBO, cada uno por su rama.
- **`categoryId` en `productQuery` acepta CSV** (`"1,2,3"`) o un solo id.
- **Borrado en cascada real**: `ProductModel.delete` borra el `Product`; Prisma cascadea sobre
  `ProductVariant`. No hay soft-delete — usar `isActive=false` para "despublicar" sin perder datos.
- **Imagen vía Cloudinary con rollback**: si `create`/`edit` fallan después de subir la imagen, se
  borra de Cloudinary en el `catch`; en `edit`, si se reemplaza la imagen, se borra la anterior tras
  confirmar el update.

## Endpoints

### Backoffice — `modules/catalog/products/products.routes.js` (montado en `/products`, auth `verifyToken`)

| Método | Ruta | Qué hace | Auth / rol |
| --- | --- | --- | --- |
| GET | `/` | Lista con filtros (`name`, `categoryId` CSV, `attributes` JSON, `minPrice`/`maxPrice`, `angle`, `limit`/`offset`); incluye inactivos si ADMIN/STAFF | Usuario autenticado |
| GET | `/options` | Por cada atributo del catálogo del tenant, los valores en uso: `{ attributes: [{ key, label, type, values }] }` | Usuario autenticado |
| GET | `/stats` | Agregados para stat cards: `total`, `active`, `lowStock`, `outOfStock` (stock por variantes; COMBO excluido de stock) | `ADMIN` / `STAFF` |
| GET | `/:id` | Detalle (con variantes activas) | Usuario autenticado |
| GET | `/:id/combo-options` | Whitelist del combo — ver [[Combos]] | Usuario autenticado |
| POST | `/` | Crea producto (multipart, imagen opcional); `type` requerido | `ADMIN` / `STAFF` |
| PATCH | `/:id/category` | Reasigna `categoryId` (incluye `null` para quitar). Si deja de mostrar valores de atributos, `409 ATTRIBUTE_VALUES_WILL_HIDE` salvo `confirmHide: true` (igual en `PATCH /:id`); ver [[Variantes]] | `ADMIN` / `STAFF` |
| PATCH | `/:id` | Edita campos + imagen; `requireBodyOrImage` exige al menos uno; `type` dispara transición | `ADMIN` / `STAFF` |
| DELETE | `/:id` | Borra producto (cascade sobre variantes) + imagen de Cloudinary | `ADMIN` / `STAFF` |

### Storefront — `modules/catalog/products/store-products.routes.js` (auth `optionalStoreAuth`, público con datos enriquecidos si hay sesión)

| Método | Ruta | Qué hace |
| --- | --- | --- |
| GET | `/` | Catálogo público (solo activos salvo admin-preview) |
| GET | `/options` | Igual que el backoffice, scoped al tenant resuelto por slug |
| GET | `/:id` | Detalle público |
| GET | `/:id/combo-options` | Whitelist del combo, público |

Validación de payload: `modules/catalog/products/products.schema.js` (`createProduct`, `updateProduct`,
`assignProductCategory`, `productQuery`). `createProduct` usa `.superRefine` para las reglas
condicionales por `type`; `updateProduct` es más permisivo (no conoce el `type` actual en DB) y deja
que `ProductModel.edit` valide contra el estado existente.

## Dependencias
- [[Categorías]] — validación de `categoryId` al crear/editar.
- [[Variantes]] — unidad de venta de los productos PRODUCTO; SKU, stock, precio, atributos flexibles
  (`attributes` + catálogo `TenantAttribute` del tenant).
- [[Carrito]] y [[Órdenes]] — consumen `productId` (+ `variantId`, siempre resuelto para PRODUCTO —
  default o explícito — y `null` solo para COMBO); `getByAngle` cuenta unidades vendidas desde
  `OrderItem.productId` para destacados de marketing.
- [[Combos]] — el otro tipo de `Product`; whitelist de productos permitidos por producto
  (`ComboAllowedProduct`) o por categoría entera (`ComboAllowedCategory`).
- [[TenantConfig]] — `productVariantsEnabled` es puramente cosmético del panel admin: no se lee en
  ningún controller/service (grep confirma que solo aparece en `schema.prisma`,
  `modules/tenants/tenant-config.schema.js` y docs) — no impide crear más de una variante por API aunque el
  tenant lo tenga en `false`.
- [[Almacenamiento de imágenes]] (Cloudinary) — imagen de producto.
- [[Redis y cache]] — `wrap()` cachea lista (180s), detalle (300s), combo-options (300s) y opciones de
  variante (600s); `getStats` reusa el TTL de lista. `getByAngle` **no** cachea.

## Integraciones externas
- **Cloudinary** vía [[Almacenamiento de imágenes]] para la imagen del producto.
- Sin otras integraciones externas directas.

## Deuda técnica / cosas raras
Etiquetas por tipo de acción — ver convención en [[App]].

- `[nota]` **Historia de los tipos** (dos rediseños sucesivos): primero se pasó de heurísticas
  implícitas ("variante sintética" `color/size: null`) a un `type` explícito de 3 valores
  (`UNIDAD`/`VARIANTE`/`COMBO`, script `prisma/migrate-product-types.js`); después se colapsó a 2
  (`PRODUCTO`/`COMBO`, migraciones `..._product_types_collapse_*` + script
  `prisma/migrate-collapse-product-types.js`) — la "variante default obligatoria" volvió, pero ahora
  explícita (`isDefault`) y como única fuente de precio/stock. Por último, `color`/`size` se
  generalizaron a `attributes` + catálogo `TenantAttribute`
  (`..._variant_flexible_attributes`, backfill SQL en la misma migración: color→`attributes.color`,
  size→`attributes.talle`).
- `[nota]` `Product.isCombo`/`comboMinItems`/`comboMaxItems` (columnas) se conservan un tiempo después
  de reemplazar `isCombo` por `type = "COMBO"` en el código — deprecadas (`isCombo` no se lee; los
  `comboMin/MaxItems` sí se usan para combos). Limpieza pendiente de `isCombo`.
- `[riesgo]` **Sin validación cruzada entre `productVariantsEnabled` y las variantes reales**: un
  tenant con el flag en `false` igual puede recibir variantes extra por API. Es puramente una señal
  de UI para el panel admin (ver [[TenantConfig]]).

## Preguntas abiertas / mejoras candidatas
- ¿Vale la pena una acción explícita "convertir a COMBO"/"convertir a PRODUCTO" en el panel admin,
  con confirmación, en vez de que la transición sea un efecto colateral de un `PATCH` genérico?
- ¿Cuándo se borra definitivamente `Product.isCombo` (columna deprecada) y el script
  `prisma/backfill-default-variants.js` (ya no aplica)?
