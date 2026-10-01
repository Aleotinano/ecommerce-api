---
lado: contrato
---

# Guía frontend: unidad de venta y cantidad fraccionada

Feature: un producto declara **en qué unidad se vende** —por unidad, por kilo, por litro, por
docena— y la cantidad de una línea puede tener decimales cuando esa unidad se mide. El cambio es
**aditivo**: no se renombró ningún campo y, para un producto que se vende por unidad (que son todos
hasta que alguien declare otra cosa), todo llega exactamente igual que antes.

> Recordá las dos apps (ver [FRONTEND_INTEGRATION.md](FRONTEND_INTEGRATION.md)): el **alta/edición**
> de la unidad es del **Panel Admin**; el **Storefront** la lee para imprimirla y para armar el
> control de cantidad.

---

## 1. La idea en una línea

`saleUnit` **no es una etiqueta decorativa**. Define qué significan los dos números que ya venías
leyendo:

| Con `saleUnit` | `price` de la variante es… | `quantity` de una línea son… |
|---|---|---|
| `"UNIT"` (default) | el precio de **uno** | **unidades** (entero) |
| `"KG"` | el precio del **kilo** | **kilos** (admite decimales) |
| `"LITER"` | el precio del **litro** | **litros** (admite decimales) |

## 2. Una sola unidad por dimensión, y los decimales en la cantidad

**No existe `GRAM`.** Medio kilo es `0.5` con `saleUnit: "KG"`.

Tener `KG` y `GRAM` a la vez significaba que el mismo peso se podía escribir de dos formas —"1500 g"
y "1,5 kg"— y ninguna de las dos funcionaba bien: en `KG` no se podía vender medio kilo, y en `GRAM`
el precio quedaba "$24 el gramo" y el carrito sumaba de a 1 gramo. La salida no fue convertir entre
unidades (eso deja una tabla de factores en cada app), sino poner los decimales donde corresponden.

El enum completo son **siete** valores:

| Se cuentan (`quantity` entero) | Se miden (`quantity` con decimales) |
|---|---|
| `UNIT`, `DOZEN`, `PACK`, `PORTION` | `KG`, `LITER`, `METER` |

**El backend no convierte nada.** `KG` y `LITER` son dimensiones sin relación entre sí, y no hay
ninguna unidad que sea múltiplo de otra. Si querés mostrar "500 g" a partir de `0.5` kg, esa es una
decisión de presentación y la hacés vos.

## 3. Los tres campos nuevos

Llegan **planos y ya resueltos**, sin objeto anidado que haya que mapear:

```jsonc
{
  "id": 12,
  "name": "Jamón crudo",
  "type": "PRODUCTO",
  "saleUnit": "KG",        // el enum — para lógica
  "saleUnitLabel": "kg",   // el rótulo, listo para concatenar
  "saleUnitStep": 0.25,    // de a cuánto suma la UI
  "variants": [ /* sin cambios */ ]
}
```

| `saleUnit` | `saleUnitLabel` | `saleUnitStep` |
|---|---|---|
| `UNIT` | `u.` | `1` |
| `DOZEN` | `doc.` | `1` |
| `PACK` | `pack` | `1` |
| `PORTION` | `porción` | `1` |
| `KG` | `kg` | `0.25` |
| `LITER` | `L` | `0.25` |
| `METER` | `m` | `0.1` |

No armes tu propia tabla: si mañana se agrega una unidad, tu copia se queda vieja y el panel y la
tienda terminan diciendo —y sumando— cosas distintas de la misma fila.

```js
`${quantity} ${saleUnitLabel}`        // "1,5 kg", "2 u."
`${money(price)} / ${saleUnitLabel}`  // "$24.000 / kg"
<input type="number" step={saleUnitStep} min={0} />
```

> [!warning] `saleUnitStep` es una pista de UI, no una regla
> El backend **no** exige que la cantidad sea múltiplo del paso. Una venta de mostrador de 1,37 kg
> salida de una balanza es legítima y entra. El paso solo decide el `step` del input y el salto de
> los botones `+`/`−`.

## 4. El control de cantidad, según el tipo de unidad

Esta es la diferencia práctica que el front tiene que resolver:

| | Producto que se **cuenta** | Producto que se **mide** |
|---|---|---|
| Control | botones `−` / `+` | input numérico con `step={saleUnitStep}` |
| Cómo se manda | `POST` / `PATCH` (±1), como siempre | **`PUT` con la cantidad absoluta** |
| Ejemplo | 3 remeras | 1,75 kg |

Podés branchear con `saleUnitStep === 1`, o con la lista de unidades continuas si preferís ser
explícito.

### `PUT /cart/:productId` — fijar la cantidad (ruta nueva)

```jsonc
PUT /cart/1234
{ "quantity": 1.75, "variantId": 9 }   // variantId opcional: sin él va la variante principal
```

Es el verbo que necesita un input numérico: mandás el valor absoluto y no un delta, así que dos
pestañas abiertas no se pisan.

- **`quantity: 0` borra la línea.** Es lo que manda un input que se vacía, y te evita elegir entre
  `PUT` y `DELETE` según el valor.
- Respuesta: `{ message, cantidad, saleUnit, saleUnitLabel, saleUnitStep }`, o
  `{ message: "Producto eliminado del carrito" }` si quedó en 0.

`POST /cart/:productId` y `PATCH /cart/:productId` **no cambiaron**: siguen sumando y restando de a
uno. Un `+` en un producto por kilo agrega 1 kg.

## 5. Errores nuevos

| Caso | Respuesta |
|---|---|
| Decimales en un producto que se cuenta (2,5 remeras) | `400` `INVALID_QUANTITY` |
| Más de 3 decimales (1,3745 kg) | `400` `INVALID_QUANTITY` |
| `saleUnit` fuera del enum (`"GRAM"`, `"KILOS"`) | `400`, `path: ["saleUnit"]` |
| `saleUnit` en un `type: "COMBO"`, **incluso `"UNIT"`** | `400` "La unidad de venta no aplica a combos" |
| `PUT` con más cantidad que el stock | `409` `INSUFFICIENT_STOCK` |

El código viene en `body.error.code`.

**Los combos siguen siendo enteros.** Un combo se vende de a uno (su precio es fijo por combo, no
por kilo de combo), y la selección de sus componentes también es entera. No muestres el selector de
unidad en el formulario de combo.

## 6. Dónde aparecen los campos

| Endpoint | Dónde |
|---|---|
| `GET /products`, `/products/:id`, `POST /products`, `PATCH /products/:id`, `PATCH /products/:id/category` | en la raíz del producto |
| `GET /store/products`, `/store/products/:id` (incluye `?angle=`) | ídem |
| `GET /products/:id/combo-options`, `/store/products/:id/combo-options` | en cada producto permitido |
| `GET /variants` | dentro de `product` de cada variante |
| `GET /cart`, `GET /store/cart` | dentro de `product` de cada línea |
| `POST` / `PATCH` / `PUT` de carrito | al lado de la cantidad, en la respuesta de confirmación |
| Todas las respuestas de orden (`/orders`, `/orders/all`, `/orders/:id`, `/store/orders`, `track/:token`, `review`) | en cada ítem de `productos[]`, junto a `cantidad` |

El link de WhatsApp del pedido cambia solo: `• 3x Jamón crudo` pasa a `• 1,5 kg Jamón crudo` cuando
el producto declara una unidad que se mide. Para `UNIT` el mensaje sale carácter por carácter igual
que antes.

## 7. Alta y edición (Panel Admin)

`saleUnit` es **opcional** en `POST /products` y `PATCH /products/:id`. Omitirlo deja `UNIT`.

```jsonc
POST /products
{ "name": "Jamón crudo", "type": "PRODUCTO", "saleUnit": "KG", "price": 24000, "stock": 12 }
```

`price` es el precio **por la unidad declarada**, y `stock` está en esa misma unidad (podés cargar
`12.5` kg).

> [!warning] Cambiar la unidad NO convierte el precio ni el stock
> Son datos cargados, no derivados. Mostrá un aviso al cambiar la unidad: *"revisá el precio y el
> stock: no se convierten solos"*.

## 8. Dos detalles operativos

- **Los primeros minutos post-deploy**, el catálogo se sirve parcialmente desde cache (hasta 300 s).
  Una entrada escrita por el código viejo puede venir **sin** los tres campos. Tratá la ausencia como
  `UNIT` / `"u."` / `1`.
- **Los pedidos viejos se re-rotulan.** La unidad se lee en vivo del producto, sin snapshot: si
  cambiás un producto de `UNIT` a `KG`, un pedido de hace tres meses pasa a mostrar "3 kg". Es el
  mismo comportamiento que ya tienen el nombre y la imagen del producto en una orden.
