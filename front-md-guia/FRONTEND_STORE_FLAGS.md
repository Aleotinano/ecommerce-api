# Flags de configuración: qué filtra cada uno en el storefront y en el panel

**Todo lo de acá sale de una sola llamada.** `GET /store/config` (con `X-Tenant-Slug`) para el
storefront, `GET /tenant-config/:tenantId` para el panel: devuelven el mismo objeto. No hay que
pedir nada más para saber qué mostrar.

Esta guía existe porque la información estaba repartida entre
[FRONTEND_INTEGRATION.md](FRONTEND_INTEGRATION.md), [FRONTEND_CHECKOUT.md](FRONTEND_CHECKOUT.md) y
[FRONTEND_CASH_REGISTER.md](FRONTEND_CASH_REGISTER.md), y no había un lugar que respondiera la
pregunta directa: *leo la config, ¿qué escondo?*

---

## Tabla de referencia

| campo | quién lo respeta | qué se filtra | si el front lo ignora |
|---|---|---|---|
| `storeMode` | **backend** | `MENU` = catálogo de lectura: sin carrito ni checkout | `404 STORE_MODE_MENU` |
| `paymentMethodsEnabled` | **backend** | métodos de pago del checkout | `400 PAYMENT_METHOD_NOT_ENABLED` |
| `fulfillmentMethodsEnabled` | **backend** | delivery / retiro | `400 FULFILLMENT_METHOD_NOT_ENABLED` |
| `depositEnabled` + `depositPercentage` | **backend** | aviso y monto de la seña | la orden nace con seña y se traba después |
| `cashRegisterEnabled` | **backend** | módulo de caja del panel | `404 CASH_REGISTER_DISABLED` |
| `customerPhoneMode` (+ `Country` / `Area`) | **backend** | obligatoriedad del teléfono | `400` de validación |
| `showOutOfStock` | **front** (y el bot) | productos sin stock en el catálogo | nada: se ven igual |
| `productVariantsEnabled` | **front** | selector de variantes | nada |
| `allowCartGuest` | **nadie** | — | nada — ver la advertencia del final |
| `currency` / `locale` | **front** | formato de precios | nada |

"**backend**" significa que el servidor rechaza la operación si el front no respetó el flag. En esos
casos el flag no es una sugerencia de diseño: es el contrato.

---

## 1. `storeMode` — si la tienda vende o solo se muestra

Dos valores: `"SHOP"` (se compra) y `"MENU"` (se lee). En `MENU` el pedido se cierra por fuera
—WhatsApp, mostrador— y el storefront **no monta carrito ni checkout**.

No es solo cosmético: con `storeMode: "MENU"`, los routers `/store/cart` y `/store/orders` responden
**`404 STORE_MODE_MENU`** enteros, incluido el historial de pedidos del cliente.

```jsonc
// GET /store/cart en un tenant de carta
{ "error": { "message": "Esta tienda no vende online: su catálogo es una carta",
             "code": "STORE_MODE_MENU" } }
```

Es 404 y no 403 a propósito: para ese tenant el carrito **no existe**, no es que falten permisos. El
`code` es lo que permite distinguirlo de un 404 de ruta mal escrita.

Los productos, las categorías y la página siguen respondiendo normalmente: la carta se ve completa.

## 2. `paymentMethodsEnabled` y `fulfillmentMethodsEnabled`

Arrays. Valores posibles: `CASH`, `TRANSFER`, `MIXED` para pagos; `DELIVERY`, `PICKUP` para entregas.

**Pintar el checkout iterando estos arrays**, nunca con los cinco valores hardcodeados. Si se manda
uno no habilitado, el `POST /store/orders` responde 400 **antes de tocar stock o vaciar el carrito**:

```jsonc
{ "error": { "message": "El método de pago no está habilitado para esta tienda",
             "code": "PAYMENT_METHOD_NOT_ENABLED",
             "details": { "pedido": "TRANSFER", "habilitados": ["CASH"] } } }
```

Ese `details.habilitados` está puesto para el mensaje de error: sirve para decir qué **sí** se puede,
no solo que esto no.

> ⚠️ **Una lista vacía significa "todo habilitado", no "ninguno".** Es contraintuitivo y es la
> trampa más fácil de esta guía. El backend saltea la validación cuando el array viene vacío, así
> que un front que interprete `[]` como "no hay métodos" deja sin opciones el checkout de un tenant
> que las acepta todas.

## 3. `depositEnabled` y `depositPercentage` — la seña

Con `depositEnabled: true`, la orden nace exigiendo una seña del `depositPercentage` % del total
antes de poder producirse. El storefront debería avisarlo **en el checkout**, con el monto ya
calculado: sin eso, el cliente confirma un pedido y se entera del anticipo por WhatsApp.

Es un snapshot por orden: cambiar el flag no reescribe pedidos ya tomados.

## 4. `cashRegisterEnabled` — el módulo de caja (panel)

Es la llave de toda la sección `/cash-register/*`. En `false`, **todos** esos endpoints responden
`404 CASH_REGISTER_DISABLED` y el módulo no se muestra.

Prendido cambia además las pantallas de **órdenes**: confirmar un cobro en efectivo o por
transferencia **sin turno de caja abierto** falla con `409 CASH_SESSION_NOT_OPEN`. Cómo manejar ese
estado está en [FRONTEND_CASH_REGISTER.md](FRONTEND_CASH_REGISTER.md) §6.

> Desde el 2026-08-20, un tenant creado con un perfil de tienda (`estandar`, `contraentrega`,
> `produccion-por-sena`) **nace con la caja prendida**. Antes venía apagada y había que prenderla a
> mano, y eso hizo que los dos primeros clientes de producción operaran sin módulo de caja. Un
> tenant de `carta` sigue naciendo sin ella.

## 5. `customerPhoneMode`, `customerPhoneCountry`, `customerPhoneArea`

`customerPhoneMode` vale `"off"`, `"optional"` o `"required"`, y el backend **lo hace cumplir en el
checkout**. `Country` y `Area` son dígitos pelados (sin `+`, sin paréntesis): sirven para prellenar y
para armar el link de `wa.me`.

Excepción que conviene conocer: en el **checkout de invitado** el teléfono es obligatorio aunque el
tenant tenga `"off"`. Sin cuenta es el único dato de contacto que queda, y un pedido que nadie puede
confirmar no sirve.

## 6. Flags que gobierna el front

- **`showOutOfStock`** — en `false`, no mostrar productos sin stock. **El backend no filtra el
  catálogo por este flag**: `GET /store/products` devuelve todo igual. Lo respeta el bot de WhatsApp
  al recomendar, y nadie más. Si el front no filtra, se ven.
- **`productVariantsEnabled`** — mostrar u ocultar el selector de variantes. Puramente de
  presentación.
- **`currency` / `locale`** — formato de precios (`"ARS"`, `"es-AR"`). Los montos viajan como
  números; el símbolo y los separadores los pone el front.

> ⚠️ **`allowCartGuest` no hace nada.** Está en la respuesta y parece la llave del carrito de
> invitado, pero **ningún service, middleware ni ruta lo lee**. El carrito de invitado está
> disponible siempre, independientemente de su valor. No lo uses como condición: hoy engaña, y el
> día que se implemente cambiaría de comportamiento sin aviso.

---

## Trampa al guardar: el `GET` y el `PATCH` no son simétricos

Vale para el **panel**, no para el storefront, y es el error más fácil de cometer al implementar
"guardar toda la pantalla de configuración".

`GET /tenant-config/:tenantId` devuelve **46 claves**. Si el panel manda esas mismas 46 en el
`PATCH`, la respuesta es **400 y no se guarda nada** — tampoco los campos que sí eran válidos:

```
[storeMode]                 storeMode no se configura desde el panel: …
[paymentMethodsEnabled]     …
[fulfillmentMethodsEnabled] …
[depositEnabled]            …
[depositPercentage]         …
[cashRegisterEnabled]       …
[cloudinaryApiKey]          Las credenciales de Cloudinary se mandan las tres juntas
[cloudinaryApiSecret]       Las credenciales de Cloudinary se mandan las tres juntas
```

**Qué excluir del `PATCH`:**

1. Los **seis campos de flujo de venta** — `storeMode`, `paymentMethodsEnabled`,
   `fulfillmentMethodsEnabled`, `depositEnabled`, `depositPercentage`, `cashRegisterEnabled`. Son de
   solo lectura: los configuramos nosotros, cliente por cliente. Deciden cuándo una orden puede
   producirse y cuánta plata se exige antes, y si el dueño de la tienda los cambiara podría trabar
   pedidos que ya están en curso. Mostrarlos como **informativos** está bien; como control editable,
   no — el `PATCH` los va a rechazar.
2. `id` y `logoUrl` — no son editables por esta vía (el logo va por
   `PATCH /tenant-config/:tenantId/logo`).
3. `cloudinaryCloudName` **suelto**. El `GET` lo devuelve pero nunca devuelve el `apiSecret`, así que
   reenviarlo solo dispara la regla de "las tres credenciales juntas". Van las tres o ninguna.

Lo más práctico es que el formulario mande **solo los campos que el usuario tocó**, en vez del objeto
entero.

---

## Un flag que NO sale de la config: `BETA_MODULES`

Todo lo de arriba se lee de `TenantConfig` y cambia **por tenant**. Hay uno más que no está en ese
objeto y que conviene conocer porque produce un 404 que no se parece a ninguno de los otros:

| endpoints | con el flag apagado |
|---|---|
| `/content-suggestions/*` | `404 MODULE_DISABLED` |
| `/page-spec/*` | `404 MODULE_DISABLED` |

Son módulos terminados que todavía no se ofrecen: el editor del storefront y las sugerencias de
contenido. Es una variable de **entorno del deploy** (`BETA_MODULES=true`), no una columna: no se
prende por tenant, se prende para toda la instalación.

El corte pasa **antes del auth**, así que un token de ADMIN válido recibe el mismo 404 que un
request anónimo. Si el panel muestra esas pantallas y la API contesta esto, no es un bug de
permisos: es un deploy donde el módulo no existe.

> `/store/page` **no** está en esa lista y no se apaga nunca. Sirve la landing ya publicada de un
> tenant, que es el resultado del editor y no el editor: apagarlo dejaría tiendas en blanco.

El panel tiene su propio interruptor gemelo (`NEXT_PUBLIC_ADMIN_BETA_MODULES`), que decide si esas
pantallas siquiera se compilan. Los dos describen la misma decisión y se mueven juntos, pero son
independientes: el panel puede esconder la pantalla y la API quedar abierta — y es exactamente esa
combinación la que el flag del backend cierra.

---

## Ver también

- [FRONTEND_INTEGRATION.md](FRONTEND_INTEGRATION.md) — el mapa general de endpoints y roles.
- [FRONTEND_CHECKOUT.md](FRONTEND_CHECKOUT.md) — el flujo completo de compra.
- [FRONTEND_CASH_REGISTER.md](FRONTEND_CASH_REGISTER.md) — el módulo de caja en detalle.
