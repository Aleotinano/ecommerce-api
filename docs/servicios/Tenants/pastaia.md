---
tags: [tenant, pastaia, estandar, variantes]
estado: en-preparacion
ultima-revision: 2026-12-22
lado: backend
---

# Pastaia

> [!note] Qué es
> Emprendimiento de pastas caseras congeladas listas para cocinar: sorrentinos, ravioles y
> raviolones de masa clásica, con relleno a elección, por caja de 12, 24 o 48 unidades.
> Delivery de martes a domingo.

> [!note] En producción, todavía de prueba
> El catálogo de esta ficha está cargado en `pastaia.omise.com.ar` desde el 2026-12-22. No hay
> clientes reales. Los precios de las gaseosas son de referencia.

## Qué es Pastaia para el sistema

| | |
| --- | --- |
| Slug | `pastaia` (tenantId 2 en producción) |
| Perfil de venta | `estandar` → `storeMode: SHOP`, CASH/TRANSFER/MIXED, DELIVERY/PICKUP, sin seña |
| Catálogo | 7 productos `PRODUCTO` con 43 variantes, más las promos (`COMBO`) |
| Categorías | Pastas, Acompañamientos, Gaseosas y Promo, todas raíces hoja |
| Atributos de variante | `relleno`, `caja`, `sabor` y `tamano`, asignados por categoría |
| Stock | 999 por variante al crearla; el seed no lo vuelve a tocar nunca |

## El catálogo

| Categoría | Productos | Atributos | Variantes |
| --- | --- | --- | --- |
| Pastas | Sorrentinos, Ravioles, Raviolones | `relleno` × `caja` | 12 cada uno |
| Acompañamientos | Salsa | `sabor` | 3 |
| Gaseosas | Coca-Cola, Sprite 1,5 L, Agua sin gas 500 ml | `tamano`, solo en Coca-Cola | 2, 1 y 1 |

| | |
| --- | --- |
| Rellenos (4) | jamón y queso · ricota y nuez · pollo y verdura · calabaza y queso |
| Cajas (3) | 12 · 24 · 48 unidades |
| Sabores de salsa (3) | Blanca · Tuco · Mixta |

La variante `isDefault` de cada pasta es **jamón y queso + 12 unidades**. `Product.price` queda en
`null` en los 7: el precio vive siempre en la variante.

## Cómo se reparten los ejes

| Eje | Dónde vive | Por qué |
| --- | --- | --- |
| Formato (3) | producto | Es lo que se compra; la categoría solo agrupa |
| Relleno (4) | atributo `relleno` | El cliente lo elige, también dentro de una promo |
| Caja (3) | atributo `caja` | Cambia el precio; una promo puede fijarla |
| Salsa (3) | producto aparte, con atributo `sabor` | Se suma al carrito; una promo la deja a elección |

**Lo que el cliente elige es una variante, no un producto aparte.** Hasta el 2026-12-22 cada relleno
y cada salsa eran productos distintos, y al armar una promo entraban las tres salsas en vez de
quedar a elección. La masa dejó de ser un eje: todo es masa clásica.

## Promos

Son `type: COMBO`, en la categoría Promo. Cada línea lleva un producto, su cantidad y los valores
que fija el comercio (`allowedAttributes`); el eje que no se fija lo elige el cliente. Las reglas
están en [[Combos]].

- **Almuerzo para dos** (producción): 1 Sorrentinos en caja de 24 y 2 Salsas, con relleno y sabores
  a elección. Creada desde el panel; no está en el seed.
- **Combo Familiar** (seed y base local): Sorrentinos y Ravioles en caja de 24 y una Coca-Cola de
  1,5 L. No está en producción.

## Cómo se construye

```bash
pnpm tenant:create --name "Pastaia" --email <email> --profile estandar
pnpm pastaia:build-menu     # menu.json -> catalogo.json
pnpm seed:pastaia           # categorías -> atributos -> productos -> promos -> config
```

`prisma/pastaia/menu.json` es, a diferencia de los otros dos tenants, **una spec matricial
y no la transcripción de una carta**: declara formatos, rellenos, cajas, salsas, gaseosas, promos y
la tabla de precios, y `build-menu.js` la **expande** en `catalogo.json`. Es el archivo que se edita a
mano para un cambio de precio o para sumar un relleno.

> [!warning] El seed no migra las categorías anteriores
> En una base con el catálogo viejo crea las categorías nuevas al lado de las que ya están. En
> producción y en local se resolvió a mano el 2026-12-22.

Todos los pasos son idempotentes: la segunda corrida no escribe nada. El de productos es
idempotente **por SKU** de la variante principal (sobrevive a un renombre).

SKU de las pastas: `PA-<PRODUCTO>-<RELLENO>-X<UNIDADES>` → `PA-RAVIOLONES-CALABAZA-Y-QUESO-X48`. Los
de la salsa llevan `SABOR` (`PA-SALSA-SABOR-TUCO`) para no chocar con los de las salsas viejas (el tope
del builder es 60). Derivado del **nombre**, nunca de
un índice: reordenar el catálogo no cambia la identidad de nada.

> [!warning] El stock no se re-escribe nunca
> `STOCK_INICIAL = 999` se aplica solo al **crear** una variante. 999 es explícitamente "no
> llevo control por variante": son 36 variantes de pasta y un freezer no se lleva bien con
> 36 contadores separados. En modo SHOP no puede ir en 0 (nada sería comprable), y si el
> seed lo re-escribiera en cada corrida borraría lo que el negocio venga manejando desde el
> panel.

## El modelo de precios

Los 36 precios de las pastas no se listan a mano. `build-menu.js` los calcula:

```
precio = base[formato][caja]
       + recargoRellenoPorUnidad × unidades   (solo los rellenos con sobreprecio)
```

y redondea a la centena. `base` es una tabla de 9 y no un precio por unidad porque las cajas
grandes llevan descuento por volumen, y eso no se deriva. Hoy ningún relleno tiene sobreprecio.
**El build imprime la grilla completa en cada corrida**, para revisarla antes de sembrar.

| | 12 | 24 | 48 |
| --- | --- | --- | --- |
| Sorrentinos y Ravioles | $15.000 | $26.000 | $35.000 |
| Raviolones | $16.000 | $28.000 | $38.000 |

Salsa: $2.000. Coca-Cola: $4.000 (1,5 L) y $4.700 (2 L). Sprite: $4.000. Agua: $1.500.

Si falta cualquier dato de precio, el build **falla y lista todo lo que falta de una vez**.

## Pendientes

Antes de vender de verdad:

1. **Precios de las gaseosas**: son de referencia de supermercados (2026-12-22) y el del agua es
   estimado.
2. **Fotos** de los 7 productos y las categorías en producción.
3. **Nombre y descripción de la tienda** en producción: la portada muestra el texto genérico.
4. **Contacto**: `contactPhone`, `contactAddress`, `contactEmail`, `socialWhatsapp` (formato
   `549…`, con el 9 de móvil que exige `wa.me`), `socialInstagram` y `customerPhoneArea`. Se
   **omiten** del objeto de `config.js` en vez de ponerse en `null`: `update: CONFIG` pisa todo lo
   que declare, y un `null` borraría lo que se hubiera cargado desde el panel.
5. **Zona de cobertura y costo del envío**: no hay campos para eso; van en `shippingPolicy`, que
   hoy solo dice lo que sabemos (martes a domingo, se despacha congelado).

## Lo que este tenant deja expuesto

- **`Categories.position` no es seteable por HTTP.** `CategoryModel.create/edit` lo aceptan y
  lo escriben, pero no está en `modules/catalog/categories/categories.schema.js` (que hace `.strip()`) ni lo pasa
  `modules/catalog/categories/categories.controller.js` — se descarta antes de llegar al service. O sea: **el orden de
  la carta solo se puede fijar desde el seed**. Reordenar = editar `menu.json`, re-buildear y
  volver a correr. Esto contradice a [[Categorías]], que dice que se setea por `PATCH /:id`.
- **`ProductVariant` no tiene `description`.** Si un relleno necesita aclaración, va en la
  descripción del producto (tope 600).
- **`GET /variants` pagina de a 20** (máx 100): hoy son 43 filas.
- **El filtro por atributos es case-sensitive** sobre el valor
  (`?attributes={"caja":"48 unidades"}`), así que el storefront tiene que usar los valores tal
  cual vienen de `/store/products/options`.

## Dependencias

- [[new-tenant-config]] — el pipeline de alta que este tenant sigue.
- [[Perfiles de flujo de venta]] — perfil `estandar`, materializado en columnas al crear.
- [[Variantes]] — los atributos se asignan por categoría.
- [[Productos]] — el precio en la variante default; `Product.price` null en PRODUCTO.
- [[Categorías]] — `position` por nivel, y el `@@unique([tenantId, name])` global.
- [[Combos]] — las promos y `allowedAttributes`.
- [[punto-healthy]] — el tenant del que sale este pipeline.
