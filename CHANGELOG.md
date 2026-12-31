# Changelog

Versiones del backend. Cada versión es un tag `vX.Y.Z` y corresponde a un deploy.
Las entradas se arman con `node scripts/checkit.js changelog <version>` y se
corrigen a mano: el borrador sale de los commits.

- **MAJOR**: cambio de API que obliga a tocar el front.
- **MINOR**: algo nuevo que el front puede usar o ignorar.
- **PATCH**: arreglos y refactors sin cambio de API.

## [Sin publicar]

## [2.1.0] — 2026-12-30

### Novedades

- **Link de seguimiento en el panel**: `trackingUrl` en `GET /orders/all` y `GET /orders/:id`, para que el negocio se lo mande a
  quien compró. Es `null` en los pedidos anteriores a esta versión, que se siguen viendo con el link que ya tenían.
- **Teléfono corregible**: `PATCH /store/orders/track/:token/contact` y `PATCH /store/orders/:id/contact`, mientras el pedido está en
  `NEW` (después, `ORDER_NOT_NEW`). La vista del cliente suma `contactPhoneEnding` y `canEditContact`.
- **Mensaje de WhatsApp más completo**: a nombre de quién es, qué opción se eligió, con cuánto paga y el vuelto.

### Cambios

- `GET /order-statuses`: para el cliente, `COMPLETED` se lee «Entregado» y `CANCELLED`, «Cancelado».

### Arreglado

- Un teléfono al que le falta un dígito, escrito con el 54 y el 9, responde `INVALID_CONTACT_PHONE`. Antes se guardaba mal.

## [2.0.1] — 2026-12-30

### Quitado

- **Restos de los escalones de envío**: `GET /delivery/tiers` y `deliveryDistanceFactor` en la config. El panel y la tienda
  publicados ya no los usan. Migración `20261230200000_drop_delivery_distance_factor`.

## [2.0.0] — 2026-12-30

### Novedades

- **Promos con valores por eje**: cada producto de `comboOptions` acepta `allowedAttributes`
  (`{ eje: [valores] }`) para acotar qué valores de cada eje entran: uno solo lo fija, varios dejan
  elegir entre esos («caja de 24, relleno jamón y queso o ricota»). `GET /products/:id/combo-options`
  lo devuelve y recorta `variants[]` a las que coinciden; un valor sin variante activa da
  `COMBO_ATTRIBUTES_NO_MATCH`. Cada producto trae `isActive`, y la ruta del admin incluye también
  los pausados para que el panel no los pierda al guardar. `isAvailable` dice si la promo se
  puede completar.
  También: una promo de solo productos fijos ya no necesita `comboMinItems`/`comboMaxItems`.

- **Atributos de variante por categoría**: cada categoría elige qué atributos del comercio
  piden sus variantes (`PUT /categories/:id/attributes`, que también crea nuevos) y una
  subcategoría suma los de su madre. El catálogo del comercio pasa a ser editable. Mover un
  producto o quitar un atributo no borra valores: quedan en `hiddenAttributes` y vuelven solos.
  **Al deployar**: los comercios existentes no tienen atributos asignados a sus categorías, así
  que sus variantes no admiten atributos hasta que se asignen desde la ficha de cada categoría.

- **Lista de categorías con datos**: `GET /categories/tree` suma `productCount` y `attributeLabels` a cada una.
  La tienda no los recibe.

- **Valores de cada atributo en la categoría**: `PUT /categories/:id/attributes` acepta también `labels`,
  `attributeOrder`, `attributeValues` y los valores de cada `newAttributes`, todo en una transacción. Renombrar
  un valor lo cambia en las variantes y en las promos que lo fijan; uno en uso no se quita. Un valor nuevo
  cargado desde una variante se suma solo a la lista. **Cambia** `attributeValues` de `GET /categories/:id`: de
  `[valor]` a `[{ value, variants }]`.
- **Colores con nombre**: el valor de un atributo `COLOR` pasa a ser su nombre («Rojo») y el tono va aparte. **Cambia**
  lo que traen las variantes en `attributes`; suman `colors: { key: "#rrggbb" }` en productos, combos y carrito, y
  `GET .../products/options` suma `colors: { valor: tono }`. En las listas de la categoría cada valor lleva `color`, y al
  crear o editar una variante `colors` trae el tono de un color nuevo. Los de la paleta y los ya usados no lo necesitan;
  otro sin tono da `400 INVALID_ATTRIBUTE_VALUE`.

- **Agotados fuera del listado**: con `showOutOfStock` apagado, `GET /store/products` (listado y destacados) no devuelve los
  productos sin ninguna variante activa con stock. El detalle por id sigue respondiendo, y no aplica a promos, servicios
  ni a las tiendas en modo carta.

- **Tiempos de producción**: `TenantConfig.prepTimeValue/prepTimeUnit` (general) y
  `Product.prepTimeValue/prepTimeUnit` (excepción, que el panel todavía no ofrece), en minutos, horas o días de trabajo
  (`workDays`). `GET /store/cart` y los pedidos devuelven `prepTime`; al pasar a `PROCESSING` se
  calcula `estimatedReady { date, time, late }`, que es cuándo está **listo**, no entregado. Se
  puede mandar a mano en `PATCH /orders/:id` o corregir en `PATCH /orders/:id/estimated-ready`.
  El listado del panel trae `suggestedReady` en los pedidos nuevos.

- **Una tienda por subdominio**: `STORE_APP_URL` acepta `https://{slug}.midominio.com`.
  Los emails y la vuelta de Mercado Pago salen con la URL de cada comercio, y los
  subdominios entran por CORS solo a `/store` y `/order-statuses`, sin tocar `ORIGINS`.

- **Cuenta de Mercado Pago a la vista**: `GET /mercadopago/account` dice qué cuenta está
  conectada y si también la usa otra tienda.

- **El bot de WhatsApp cierra pedidos**: pregunta retiro o envío (con dirección) y efectivo
  o transferencia, muestra el resumen con el total del backend (tool `previewOrder`) y
  registra la orden `BOT` recién cuando el cliente confirma. `GET /orders` suma
  `creationContext` (la charla) para el panel. Simulador local: `pnpm bot:chat <slug>`.

- **Devoluciones pendientes a la vista**: un pago de Mercado Pago sobre un pedido
  cancelado se anota en el pedido, que sigue cancelado, y las canceladas con plata por devolver
  no se van del tablero. `POST /orders/:id/payments` acepta `GATEWAY` en un `REFUND`.
- **El link de Mercado Pago vence** a las 24 h.

- **Demo a prueba de visitantes**: en el tenant demo no se cambian ni se quitan fotos (tampoco
  por link) ni se elimina del catálogo (`403 DEMO_READ_ONLY`), porque el reset no repone las
  fotos. `/auth/login` y `/auth/demo` devuelven `tenant.isDemo`.

- **Cobro online con interruptor**: `mercadoPagoCheckoutEnabled` en la config, editable por el
  comercio. Conectar la cuenta ya no alcanza para que la tienda ofrezca Mercado Pago; quien ya
  tenía una conectada queda activado por la migración.
- **Cómo pagó, al completar**: `PATCH /orders/:id` con `status: "COMPLETED"` acepta `channel`
  (`CASH` o `TRANSFER`) y registra por ahí todo lo que faltaba. Destraba las de Mercado Pago sin pagar.
- **Revisión de órdenes**: `POST /orders/:id/review` acepta `cashChangeFor` (`null` lo borra; `400
  CASH_CHANGE_TOO_LOW` o `CASH_CHANGE_NOT_APPLICABLE`) y devuelve `image` en cada producto.

- **Cobro del envío**: precios fijos. Uno general (`deliveryBasePrice`), otro opcional por zona (`price`) y un extra para las
  direcciones a más de cierta distancia del local (`deliveryFarKm`, `deliveryFarExtra`).
  **Reemplaza a los escalones**: sale `PUT /delivery/tiers`,
  `GET /delivery/tiers` queda devolviendo `[]` hasta el panel nuevo, y las cotizaciones cambian `pricing: "TIERS"`, `tier` y
  `effectiveKm` por `"FIXED"`, `farApplied` y `zone`.
- **Zonas de envío**: el comercio dibuja dónde entrega y dónde no (`/delivery/zones`), y puede sumar una distancia máxima
  (`deliveryMaxKm`). Dos del mismo tipo no se pisan (`DELIVERY_ZONE_OVERLAP`) y se
  ordenan con `PUT /delivery/zones/order`. Los pedidos guardan `deliveryZoneName`.
- **El comercio prende el cobro solo**: `deliveryPricingEnabled` se edita por `PATCH /tenant-config/:id` y, si falta algo, da
  `409 DELIVERY_NOT_READY` con qué falta. Se va el script `set-delivery-pricing.js`.
  **Al deployar**: la migración borra los escalones y apaga el cobro donde estuviera prendido. Publicar la tienda junto
  con la API, porque la actual solo muestra el precio con `"TIERS"`.
- **Mensaje de WhatsApp del pedido**: suma el envío (el precio, `gratis` o `a coordinar`); sin precio cargado el total dice
  `Total sin envío`.
- **Mostrador fuera de zona**: `POST /orders` ya no rechaza el pedido; lo crea sin precio de envío y
  devuelve `deliveryWarning`.

### Arreglos

- **Deshacer una entrega** ya no devuelve el stock: el pedido sigue preparado.
- **Cobros**: dos confirmaciones a la vez ya no anotan dos cobros. Se puede cobrar la diferencia si
  sube el total, completar una transferencia o una seña cobradas en parte, y volver a cobrar después de
  una devolución total. `pendingByChannel` nunca suma más que `pending`.
- **Corregir la dirección** borra las coordenadas y el link de Maps viejos, y `null` en las coordenadas
  es «sin ubicación» en vez de 0,0.
- **Pago mixto**: si el total cambia y no viene un desglose nuevo, la diferencia va al efectivo. Sin
  efectivo que cobrar, la orden pasa a transferencia.
- **Precio al corregir cantidades**: vale el de la compra, no el actual del catálogo. La promo por
  cantidad se recalcula: si baja del mínimo se pierde, y si llega se aplica.
- **Reparto**: con Despacho apagado, una orden que quedó con cadete se completa desde el panel. Asignar
  una orden Nueva da `409 ORDER_NOT_IN_PRODUCTION`.
- **Envíos de WhatsApp**: el número de prueba de Meta ya le contesta a los móviles argentinos, que
  tiene guardados con el 15, y el log dice por qué Meta no entregó un mensaje que había aceptado.
- **Bot de WhatsApp**: cuando el modelo falla (por ejemplo, un 503 de Gemini por demanda), el
  cliente recibe el aviso, pero el aviso ya no se guarda en el historial ni en la charla de la orden.
- **Bot con Gemini**: devuelve la `thoughtSignature` de cada llamada a tool. Sin eso
  Gemini rechaza el turno siguiente con 400 y el bot contestaba siempre «no puedo procesar».
- **Búsqueda del bot**: si ningún producto se llama como lo pidió el cliente, busca por
  categoría («cookies» encuentra lo que hay en «Cookies Clásicas»).
- **Arranque**: si el puerto está ocupado, la API corta con error en vez de decir que levantó.
- **Subida de imágenes**: si Cloudinary falla, la API responde un mensaje entendible y sin datos internos
  (`503 UPLOAD_FAILED`, o `400 UPLOAD_FILE_REJECTED` si el problema es el archivo).
- **Emails de verificación**: los links van a las páginas que existen,
  `APP_URL/verify-email` en el panel y `STORE_APP_URL/me/verify-email` en la tienda.
- **Mercado Pago**: después de pagar, el comprador vuelve al seguimiento de su pedido
  (`STORE_APP_URL/pedido/:token`) y no a una página de texto de la API.

### Quitado

- **Comprobantes de transferencia**: `/orders/:id/receipts`, el archivo y `receiptIds` en
  `confirm-transfer`, `receiptsCount`, `details.comprobantes` y el permiso `comprobantes:borrar`.
- **Vencimiento de pedidos**: un pedido que nadie aceptó ya no se cancela solo, queda en `NEW` hasta que
  alguien lo mueva o lo cancele. Se van `scripts/expire-orders.js`, `pnpm orders:expire` y la edición de
  `orderExpiryHours` (el `PATCH` lo ignora). La columna queda sin uso.

### Deploy

- Valores por categoría: la migración `20261226180000_category_attribute_values` crea las listas con lo que ya usan
  las variantes. Publicar el admin enseguida: el panel anterior no entiende el `attributeValues` nuevo.
- Colores con nombre: la migración `20261226210000_category_attribute_value_color` cambia los códigos conocidos por su
  nombre en listas, variantes y promos; uno desconocido queda con su código. Publicar también la tienda enseguida: la
  anterior busca un código en `attributes`.
- Vencimiento de pedidos: borrar del crontab del servidor la línea de `scripts/expire-orders.js` (cada 15
  minutos). Hasta que se despliegue o se borre la línea, los pedidos sin aceptar se siguen cancelando.
- Comprobantes: la migración `20261223150000_drop_order_receipts` borra la tabla y no se recupera.
  **Antes**, ver si quedan archivos (`SELECT count(*) FROM "OrderReceipt" WHERE "deletedAt" IS NULL`) y
  borrarlos desde el panel viejo: sin la tabla quedan en Cloudinary sin nada que los apunte, y llevan CBU.
  Publicar primero el panel que ya no los usa.
- Precio de la compra: correr la migración `20261223120000_order_item_original_price` y regenerar el
  cliente de Prisma. Las órdenes anteriores conservan el precio que tenían, promo incluida.
- Tiempos de producción: correr la migración `20261215200000_prep_time` y regenerar el cliente de
  Prisma, y borrar las claves `t<tenantId>:config` de Redis al terminar. Va antes que el panel y la
  tienda.
- `APP_URL` y `STORE_APP_URL` tienen que estar en el `.env` de producción **antes** de
  desplegar: sin `APP_URL` el link del panel cae a la API y da 404, y sin
  `STORE_APP_URL` los emails y la vuelta de Mercado Pago apuntan a `localhost`.
- El interruptor de cobro online necesita el panel nuevo: si sale solo el backend, quien conecte
  una cuenta no tiene dónde activarlo. La config cacheada en Redis (10 min) todavía no trae el
  campo, así que hay que borrar las claves `t<tenantId>:config` al terminar el deploy o la tienda
  deja de ofrecer Mercado Pago hasta que venzan.
- Los pedidos cancelados que ya tenían plata cobrada vuelven a aparecer en el tablero: si esa plata
  ya se devolvió, se registra la devolución en cada uno y salen.

## [1.0.1] — 2026-12-10

### Cambios de API

- **Órdenes**: el stock se descuenta al aceptar la orden (primer paso a
  `PROCESSING`/`READY`/`COMPLETED`) y vuelve si se cancela; `409
  INSUFFICIENT_STOCK` sale al aceptar. Completar con saldo por transferencia sin
  confirmar responde `409 TRANSFER_NOT_CONFIRMED` (#51 de la revisión del 7/12).
- **Vencimiento de pedidos**: `TenantConfig.orderExpiryHours` (default 24, editable
  1–720). `scripts/expire-orders.js` cancela con trigger `AUTO` los pedidos de la
  tienda sin aceptar ni cobrar. Requiere migración y la línea de cron de
  DEPLOY §9.
- **Demo**: `POST /auth/demo` entra como el admin de la demo sin contraseña (404
  `DEMO_NOT_AVAILABLE` si no hay). En la demo, `PATCH` de productos, variantes y
  categorías con `name`/`description` es `403 DEMO_READ_ONLY`, y las altas tienen un
  cupo diario (`429 DEMO_LIMIT_REACHED`). El reset borra lo que crean los visitantes.

- **Mercado Pago por comercio**: el pedido de la tienda se puede pagar online con
  `paymentMethod: "MERCADOPAGO"` cuando el comercio conectó su cuenta
  (`mercadoPagoCheckout` en `/store/config`). El link se pide con el token de
  seguimiento (`POST /store/mercadopago/track/:token`), cobra lo que falta en la
  cuenta del comercio, y el aviso llega a `/mercadopago/webhook/:tenantId`, donde se
  verifica contra la API de MP con el token del comercio. Cobrar no acepta el pedido.
  Se quitan el link desde el panel, el webhook global y las variables `ACCESS_TOKEN`,
  `PUBLIC_KEY` y `MP_WEBHOOK_SECRET`.
- **Conectar Mercado Pago (OAuth)**: `POST /mercadopago/oauth/connect` devuelve la URL de
  autorización y `/mercadopago/oauth/callback` guarda la cuenta y vuelve a
  `/dashboard/config`. Un cron diario (`scripts/refresh-mp-tokens.js`) renueva los tokens
  antes de los 180 días. Pegar el token a mano sigue andando. Variables nuevas:
  `MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET`.
- **Host de producción**: la API pasa a `https://api.omise.com.ar` (Cloudflare
  Tunnel). El de `ts.net` sigue andando hasta que los fronts apunten al nuevo.

### Seguridad

- **Registro**: en producción el registro público de tiendas y clientes solo se abre
  con `ALLOW_SIGNUP=true` y SMTP configurado. Antes alcanzaba con el SMTP (#50 de la
  revisión del 7/12).

### Deploy

- El `migrate` va con `run --build`: `build` no reconstruye los servicios con perfil
  y sin eso corre la imagen vieja sin las migraciones nuevas.
- `scripts/backup-db.sh` queda ejecutable para el cron.

## [1.0.0] — 2026-12-05

Cierre del MVP de portfolio (plan en [docs/AUDIT.md](docs/AUDIT.md) §g), desplegado
en mica con la tienda de demo. Resumen de lo hecho, en parte previo al formato de
commits con trailers:

### Cambios de API

- `GET /auth/me` agrega `tenant.isDemo`; nuevo error `403 DEMO_READ_ONLY` en el
  tenant demo (ad0c0df).

### Infraestructura

- **compose de prod**: puerto del host configurable con `HOST_PORT` (default 3001;
  en mica, 3002) (d6e33ca).

### Cambiado

- **orders**: aceptar una orden de la tienda es pasarla a producción; ya no hay paso
  de revisión ni avance automático (a7679d7).
- **Estructura**: módulos por dominio en `modules/`, compartido en `shared/` (infra,
  storage, domain, utils), patrón único de carpetas dentro de cada módulo. Caja y
  despacho congelados en `modules/_frozen`; chat, WhatsApp, page-spec y sugerencias
  en `modules/_beta`. Sin cambios de API (b0138ad, 88e06e5, 4264f70 y anteriores).

### Arreglado

- **catalog/products**: cambiar el tipo de un producto limpia las líneas de carrito
  afectadas (e8668a5).

### Agregado

- **seed:demo**: tenant `demo` para el portfolio (`pnpm seed:demo`), con reset
  nocturno que también limpia lo que cargan los visitantes.
- **auth**: modo demo (`Tenant.isDemo`). El panel de la demo pública no puede tocar
  Equipo ni Configuración ni subir archivos (`403 DEMO_READ_ONLY`), y `GET /auth/me`
  devuelve `tenant.isDemo`.
- **scripts**: `checkit.js`, chequeo de commits con resumen por módulo,
  borrador de CHANGELOG y un hook `commit-msg` que valida el formato.
- **tests**: ciclo de una orden de la tienda de punta a punta por HTTP (5e65e2c).
- **docs**: checklist E2E del ciclo de una orden (d85ca23).
