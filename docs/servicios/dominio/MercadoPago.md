---
tags: [servicio, dominio/pagos]
estado: estable
ultima-revision: 2026-12-15
lado: backend
---

# MercadoPago

## Propósito
Cobro online de un pedido de la tienda con el checkout de Mercado Pago, **en la cuenta del
comercio**. Arma el link de pago y procesa el aviso de pago para anotar el cobro en el libro de
[[Órdenes]]. No mueve el estado del pedido.

> [!note] Una sola cuenta de MP por comercio (2026-12-10)
> El mismo token que el comercio conecta para [[Movimientos]] (`TenantConfig.mercadoPagoAccessToken`,
> cifrado) sirve para cobrar. No hay token de plataforma: antes el checkout usaba un `ACCESS_TOKEN`
> global y la plata iba a una sola cuenta.

## Conectar la cuenta
- **OAuth** (`modules/payments/oauth.service.js`): `POST /mercadopago/oauth/connect` arma la URL de
  autorización con un `state` JWT firmado (tenant + usuario, 10 min). La vuelta
  (`GET /mercadopago/oauth/callback`) no tiene sesión confiable, así que el tenant sale del `state`;
  canjea el `code`, guarda access y refresh token cifrados y el vencimiento, y redirige a
  `/dashboard/config?mercadopago=connected|error`.
- No rechaza usuarios de prueba, a diferencia del token pegado: conectar un vendedor de prueba es
  como se prueba el checkout.
- **Renovación**: `scripts/refresh-mp-tokens.js` (cron diario) renueva los que vencen en menos de 30
  días. Si MP rechaza el refresh, la cuenta se desconecta; si no responde, se reintenta al día
  siguiente.
- **A mano**: `PATCH /tenant-config` con `mercadoPagoAccessToken` sigue andando (sin app de
  plataforma). Pegar o desconectar borra lo que hubiera del OAuth.
- Variables: `MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET`. Sin ellas, `connect` es `503
  MERCADOPAGO_OAUTH_NOT_CONFIGURED`.

## Cuándo se ofrece
- Con la cuenta conectada **y** `TenantConfig.mercadoPagoCheckoutEnabled` en `true`, `/store/config`
  devuelve `mercadoPagoCheckout: true` y el checkout acepta `paymentMethod: "MERCADOPAGO"`.
- `mercadoPagoCheckoutEnabled` lo prende el comercio (`PATCH /tenant-config/:tenantId`) y nace en
  `false`: la cuenta también se conecta solo para leer transferencias ([[Movimientos]]). La migración
  lo dejó en `true` a quien ya tenía una cuenta conectada.
- Prenderlo sin cuenta es `409 MERCADOPAGO_ACCOUNT_NOT_CONNECTED`. Desconectar la cuenta lo apaga; si la
  desconecta la renovación, se conserva y vuelve a valer al reconectar.
- Apagarlo solo corta los pedidos nuevos (`400 PAYMENT_METHOD_NOT_ENABLED`): el link y el webhook de los
  que ya eligieron Mercado Pago siguen andando.
- No depende de `paymentMethodsEnabled` (que configura la plataforma por perfil). Sin cuenta, el
  checkout con `MERCADOPAGO` es `409 MERCADOPAGO_ACCOUNT_NOT_CONNECTED`.

## Reglas de negocio / invariantes
- **Link de pago** (`MercadoPagoModel.createCheckout`): se pide con el **token de seguimiento** del
  pedido, sin cuenta de cliente. Rechaza un pedido que no es `MERCADOPAGO`
  (`PAYMENT_METHOD_NOT_MERCADOPAGO`), cancelado (`ORDER_CANCELLED`) o ya pagado
  (`ORDER_ALREADY_PAID`), todos 409.
- Se cobra **lo que falta** (`paymentSummary().pending`) en un solo ítem "Pedido #N": incluye el
  envío y descuenta cualquier cobro previo, así el monto del aviso coincide con lo esperado.
- **El link vence** (`expires` / `expiration_date_to`): con el pedido si todavía nadie lo aceptó
  (`orderExpiresAt`, `modules/orders/lib/expiry.js`, la misma cuenta que usa el cron), y a las 24 h si ya
  se aceptó. Pedir otro es volver a tocar el botón del seguimiento. Un pedido vencido que el cron todavía
  no canceló responde `409 ORDER_CANCELLED`. No cubre todo: el comercio puede cancelar antes, y un pago
  iniciado a tiempo (efectivo en un Rapipago, por ejemplo) se puede aprobar después.
- `notification_url` = `${BASE_URL}/mercadopago/webhook/:tenantId`: el tenant va en la URL porque
  cada cuenta es de un comercio distinto.
- **Vuelta del comprador**: las tres `back_urls` van a `${STORE_APP_URL}/pedido/:token`, el seguimiento
  del pedido, que muestra el estado real. `auto_return` se manda solo si esa URL es https. Con
  `STORE_APP_URL=https://{slug}.midominio.com`, la URL es la del comercio que cobra.
- **Webhook** (`MercadoPagoModel.handleWebhook`): no le cree al cuerpo del aviso. Le pregunta a MP por
  el pago **con el token del comercio** y solo anota si el pago existe en esa cuenta, lo cobró esa
  cuenta (`collector_id`), está `approved` y su `external_reference` es una orden de ese tenant. Eso
  reemplaza la firma con `MP_WEBHOOK_SECRET`, que era un secreto por aplicación y no sirve con una
  cuenta por comercio.
- El cobro entra al libro como `OrderPayment` con `channel: GATEWAY` y nota `Mercado Pago <id>`. La
  nota es la que evita anotarlo dos veces cuando MP repite el aviso.
- **Cobrar no mueve el estado**: el pedido sigue esperando que la casa lo acepte. Al tener un cobro,
  no vence solo (ver [[Órdenes]] → vencimiento).
- **Un pago aprobado sobre un pedido cancelado entra al libro y el pedido sigue cancelado**
  (2026-12-15): no se reabre ni toma stock. Esa fila es la que hace que el panel avise que hay que
  devolver la plata. La devolución se hace en Mercado Pago y se anota con
  `POST /orders/:id/payments` `{ kind: "REFUND", channel: "GATEWAY" }`; no hay reembolso automático.
- Siempre se responde 200 a lo que se procesó o se ignoró; solo un error al consultar a MP deja que
  reintente.

## Endpoints

| Método | Ruta | Qué hace | Auth |
| --- | --- | --- | --- |
| POST | `/store/mercadopago/track/:token` | Link de pago del pedido → `{ init_point, amount }` | Token de seguimiento (`orderTrackLimiter`) |
| POST | `/mercadopago/webhook/:tenantId` | Aviso de pago; se verifica contra la API de MP | `webhookLimiter`, sin login |
| POST | `/mercadopago/oauth/connect` | URL para conectar la cuenta → `{ url }` | Panel, permiso `configuracion` (bloqueado en la demo) |
| GET | `/mercadopago/account` | Cuenta conectada → `{ userId, nickname, email, usedByOtherStore }`; nombre y email en `null` si MP no responde | Panel, permiso `configuracion` |
| GET | `/mercadopago/oauth/callback` | Vuelta de MP: guarda los tokens y redirige al panel | `state` firmado |
| GET | `/mercadopago/success` \| `/failure` \| `/pending` | Texto plano. Ya no se usan en links nuevos; quedan para los emitidos antes | Público |

## Dependencias
- [[Órdenes]] — `OrderModel.getByTrackingToken` y `registerPayment`.
- [[Movimientos]] — comparten la cuenta del comercio (`modules/payments/lib/tenant-account.js`,
  `shared/infra/mercadopago-account.js`).

## Pendiente
- Probado con mocks de la API de MP; falta la prueba E2E con una cuenta real.
