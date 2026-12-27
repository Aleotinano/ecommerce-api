---
tags: [servicio, dominio/categorias]
estado: estable
ultima-revision: 2026-12-17
lado: backend
---

# Categorías

## Propósito
Árbol de categorías/subcategorías por tenant para clasificar productos, con soporte de imagen (subida
directa o URL externa) e ícono. Sostiene el filtro de catálogo del storefront y la navegación del panel
admin.

## Modelo de datos
Fuente: `prisma/schema.prisma` (modelo `Categories`; nombre del archivo/servicio en inglés
`categories`, aunque en la prosa del producto se hable de "categorías").

- **`Categories`** — `tenantId`, `name` (único por tenant), `description?`, `icon?` (string libre,
  ej. nombre de ícono), `imageUrl?`, `imgPublicId?` (Cloudinary), `isActive=true`, `parentId?`
  (self-relation `parent`/`children`, árbol de un tenant), `position` (`Int @default(0)`, agregado
  2026-07-20 — orden de display dentro de su nivel), `type` (`ProductType @default(PRODUCTO)`,
  agregado 2026-10-01 — qué tipo de producto agrupa). Relación `products: Product[]` y
  `comboAllowedIn: ComboAllowedCategory[]` (ver [[Combos]]) y `attributes: CategoryAttribute[]`
  (2026-12-17: qué atributos de variante usan sus productos, ver [[Variantes]]).
- Índice único `(tenantId, name)`.
- **`type` reusa el enum `ProductType`** y no uno propio: un tipo de producto nuevo trae su
  categoría sin migrar dos enums, y así entró `SERVICIO` (ver [[Servicios]]). Existe para que las
  listas de productos, combos y servicios del admin no ofrezcan las mismas categorías en su filtro. La migración `20261001130000_category_type`
  dedujo el tipo de lo que cada categoría ya tenía: es COMBO la que solo tenía combos, y el padre
  sin productos cuyas hijas lo son todas. Las vacías y las mezcladas quedaron en PRODUCTO.
- **Orden de listado**: `getTree`/`getAll` ordenan `orderBy: [{ position: "asc" }, { id: "asc" }]`
  (`services/categories.js`) — antes de agregarse `position`, el orden implícito era por id de
  creación; hoy es configurable. **Pero no por HTTP**: `CategoryModel.create`/`edit` aceptan y
  escriben `position`, y sin embargo el campo no está en `schemas/category.schema.js` (que hace
  `.strip()`) ni lo destructura `controllers/categories.js` — un `position` enviado por el cliente
  se descarta antes de llegar al service. Hoy el único camino real es un seed en Node que llame al
  service directo (`prisma/<slug>/categorias.js`). Ver Deuda técnica.

## Reglas de negocio / invariantes
- **Nombre único por tenant**: `create`/`edit` rechazan con `409 CATEGORY_ALREADY_EXISTS` si ya existe
  otra categoría con el mismo `name` en el tenant (case-sensitive, comparación directa de Prisma).
- **Jerarquía sin ciclos**: `ensureNoCircularHierarchy` recorre la cadena de `parentId` hacia arriba al
  editar; si `parentId === id` propio (`400 INVALID_PARENT_CATEGORY`) o si en algún punto de la cadena
  se vuelve a llegar al propio `id` (`400 CATEGORY_CIRCULAR_HIERARCHY`), rechaza. Solo corre si
  `parentId` viene definido en el PATCH.
- **`parentId` debe existir y pertenecer al tenant** (`ensureParentExists`), si no `404
  PARENT_CATEGORY_NOT_FOUND`.
- **Tipo**:
  - Un producto solo entra en una categoría de su mismo `type`. Esto vale en create, edit,
    `assignCategory` y al cambiar el tipo del producto (su categoría actual tiene que servirle). Si
    no, `400 CATEGORY_TYPE_MISMATCH` con `details: { categoryType, productType }`. Lo valida
    `ensureCategoryFitsProduct` en `services/productos.js`.
  - Una subcategoría tiene el `type` de su padre. Si no se manda, lo hereda; si se manda otro,
    `400 CATEGORY_TYPE_MISMATCH`.
  - Cambiar el `type` de una categoría que tiene productos o subcategorías de otro tipo, o que
    está en la whitelist de un combo, da `409 CATEGORY_TYPE_IN_USE` con
    `details: { products, children, comboRules }`. Hay que vaciarla antes.
  - La whitelist de categorías de un combo (`comboCategoryOptions`) solo admite categorías
    PRODUCTO, porque la regla elige los componentes. Si no, `400 CATEGORY_TYPE_MISMATCH`.
- **Borrado bloqueado si tiene relaciones**: no se puede borrar una categoría con productos asociados
  (`409 CATEGORY_HAS_PRODUCTS`) ni con subcategorías (`409 CATEGORY_HAS_CHILDREN`) — hay que
  reasignar/vaciar primero. `create`/`edit`/`delete` corren dentro de `prisma.$transaction` para que la
  validación y la escritura sean atómicas.
- **Imagen: dos caminos coexisten** — subida multipart a Cloudinary (`uploadImage` +
  `normalizeMultipartBody` en la ruta) o `imageUrl` como string plano (para pegar una URL externa). En
  `edit`, si llega un archivo nuevo o un `imageUrl` distinto al existente, se borra la imagen anterior
  de Cloudinary **después** de confirmar el update; si `create`/`edit` fallan tras subir la imagen
  nueva, se hace rollback borrándola del `catch`. `delete` también borra la imagen de Cloudinary al
  borrar la categoría.
- **`updateCategory` (schema) no exige "al menos un campo"** (`.strip()` sin refine) — lo corta
  `requireBodyOrImage` en la ruta, porque un update que solo manda imagen (sin JSON body) es válido y
  ese refine lo hubiera rechazado incorrectamente.
- **Atributos de variante** (2026-12-17): una categoría elige qué atributos del catálogo del
  comercio usan sus productos; una subcategoría suma los de sus madres. `GET /:id` devuelve
  `attributeKeys` (propios), `inheritedAttributeKeys` y, salvo en la tienda, `attributeValues`
  (`{ key: [{ value, variants }] }`, con `color` en los de color; `variants` cuenta también las pausadas). Cambiarlos reacomoda los valores de las
  variantes de toda la rama y, si alguno se deja de mostrar, pide `confirmHide` (`409
  ATTRIBUTE_VALUES_WILL_HIDE`). Detalle en [[Variantes]].
- **Valores de cada atributo** (2026-12-26, `CategoryAttributeValue`, `lib/attribute-values.js`): la lista es de la
  categoría que define el atributo, y sus subcategorías usan esa misma, sin sumar propios. Las variantes siguen
  guardando el texto: la lista ordena, evita repetidos (sin mirar mayúsculas ni acentos) y permite renombrar en
  todas a la vez, incluidos `hiddenAttributes` y `ComboAllowedProduct.allowedAttributes`. Un valor que usa una
  variante y no está en la lista (un seed que escribe directo) se muestra igual, al final. Los pedidos leen la
  variante en vivo, así que un nombre nuevo también se ve en los viejos.
- **Colores** (2026-12-26, `CategoryAttributeValue.color`, `lib/attribute-colors.js`): el valor es el nombre y `color`,
  su tono (`#rrggbb`). Si no viene, se usa el que ese nombre tenga en otra categoría o el de la paleta
  (`shared/domain/color-names.js`, igual a la del admin); si no hay ninguno, `400 INVALID_ATTRIBUTE_VALUE`. Cambiar el
  tono no toca las variantes. Un código escrito como valor toma el nombre de ese tono, o queda como está si no tiene.
- **Cache**: `getTree` cachea 300s por tipo (`wrap`, key `t<tenantId>:cat:tree:<type|all>`); cualquier escritura invalida
  todo el patrón `t<tenantId>:cat:*`.

## Endpoints

### Backoffice — `routes/categories.js` (montado en `/categories`, auth `verifyToken`)

| Método | Ruta | Qué hace | Auth / rol |
| --- | --- | --- | --- |
| GET | `/` | Lista plana; `?includeChildren=true` incluye hijos directos por fila; `?type=` filtra por tipo | Usuario autenticado |
| GET | `/tree` | Árbol completo `parent`/`children` anidado, cacheado; `?type=` filtra por tipo. Cada categoría trae `productCount` (los propios, con los pausados y sin los de sus subcategorías) y `attributeLabels` (con los heredados), que se calculan fuera del cache (`getTreeWithSummary`) | Usuario autenticado |
| GET | `/:id` | Detalle con `parent` y `children` | Usuario autenticado |
| POST | `/` | Crea (multipart, imagen opcional) | `ADMIN` / `STAFF` |
| PATCH | `/:id` | Edita campos + imagen; `requireBodyOrImage` exige al menos uno | `ADMIN` / `STAFF` |
| PUT | `/:id/attributes` | `{ attributeKeys, newAttributes?, confirmHide? }` → `{ attributeKeys, inheritedAttributeKeys }`. Las heredadas se ignoran. `newAttributes: [{ label, type? }]` crea en el catálogo del comercio los que no existan (key derivada del nombre; si ya hay uno con ese nombre, sin importar mayúsculas ni acentos, se usa ese) en la misma transacción; tope 12 → `400 ATTRIBUTE_LIMIT`. Opcionales: `newAttributes[].values`, `labels: [{ key, label }]` y `attributeOrder: [key]` (cambian en todo el comercio), y `attributeValues: [{ key, values: [{ value, from?, color? }] }]`, la lista completa y ordenada de cada atributo propio (`from` = valor anterior; sin `from`, es nuevo). Errores: `400 DUPLICATE_ATTRIBUTE_VALUE`, `400 INVALID_ATTRIBUTE_VALUE`, `409 ATTRIBUTE_VALUES_STALE` (la lista cambió mientras se editaba), `409 ATTRIBUTE_VALUE_IN_USE` | `catalogo` |
| DELETE | `/:id` | Borra si no tiene productos ni hijos + borra imagen de Cloudinary | `ADMIN` / `STAFF` |

### Storefront — `routes/store/categories.js` (auth `optionalStoreAuth`)

| Método | Ruta | Qué hace |
| --- | --- | --- |
| GET | `/` | Lista plana pública (`?type=` igual que el admin) |
| GET | `/tree` | Árbol público (mismo `CategoryModel.getTree`, `?type=` igual que el admin) |
| GET | `/:id` | Detalle público — **incluye `parent`/`children` igual que el admin**, no hay una versión "reducida" para el storefront |

Ambos lados llaman al mismo `CategoryModel` — no hay lógica distinta en el controller de store, solo un
wrapper delgado sobre el mismo servicio. Validación: `schemas/category.schema.js` (`createCategory`,
`updateCategory`, `categoryQuery` para `?type=`); `validateId`/`categoryId` para el param `:id`.
Sin `?type=` se devuelven todas, como antes: un front que no lo manda no se rompe.

## Dependencias
- [[Productos]] — `Product.categoryId` referencia esta tabla; `delete` chequea productos asociados.
- [[Combos]] — `ComboAllowedCategory` referencia una `Categories` para whitelistear categorías enteras
  dentro de un combo.
- [[Almacenamiento de imágenes]] (Cloudinary) — imagen de categoría.
- [[Redis y cache]] — cache del árbol (300s).
- [[Multi-tenancy]] — todo scoping por `tenantId`.

## Integraciones externas
- **Cloudinary** para la imagen de categoría (subida directa) o simplemente una URL externa validada
  por schema (sin integración, solo formato).

## Deuda técnica / cosas raras
Etiquetas por tipo de acción — ver convención en [[App]].

- `[nota]` Naming: archivos/modelo en inglés (`categories.js`, `Categories`) mientras el dominio del
  producto conversa en español ("categorías"). Informativo, no bloqueante.
- `[bug]` **`position` es inalcanzable desde la API.** El parámetro existe en
  `CategoryModel.create`/`edit` (`services/categories.js:130,176`) pero ninguna capa HTTP lo deja
  pasar: no está en `createCategory`/`updateCategory` (`schemas/category.schema.js`) ni en
  `controllers/categories.js`. Consecuencia: toda categoría creada desde el panel nace en
  `position = 0` y el orden cae al desempate `{ id: "asc" }`; el orden solo se puede fijar desde un
  seed. Detectado al preparar [[pastaia]], donde el orden de las 4 raíces es el del grid de la
  landing. El fix es sumar `position` a los dos schemas Zod y al destructuring del controller.
- `[nota]` `GET /:id` del storefront devuelve `parent`/`children` igual que el admin — no hay
  necesidad hoy de una versión reducida, pero si el árbol crece podría valer la pena limitar el payload
  público.

## Preguntas abiertas / mejoras candidatas
- Una vez que `position` sea escribible por `PATCH /:id` (ver el `[bug]` de arriba), ¿conviene
  además un endpoint de reorden batch (`PATCH /reorder` con una lista de `{id, position}`), en vez
  de mover una categoría a la vez?
