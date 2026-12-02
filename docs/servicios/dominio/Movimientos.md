---
tags: [servicio, dominio/pagos]
estado: estable
ultima-revision: 2026-10-01
lado: backend
---

# Movimientos de cuenta

## Propósito
Saca al admin de revisar el banco a mano para confirmar transferencias. Los clientes de los tenants
transfieren al **alias/CVU de Mercado Pago** del negocio. Eso es gratis, a diferencia del checkout de
[[MercadoPago]], que cobra comisión. Este módulo:
1. **importa** esas transferencias desde la API de MP como `AccountMovement`, la fuente de verdad de
   "entró $X a tal hora";
2. las muestra en una **bandeja** con **órdenes candidatas** sugeridas;
3. cuando una persona **vincula** un movimiento a una orden, crea la fila del libro de cobros de
   [[Órdenes]], y de ahí sale lo demás (`paymentStatus`, [[Caja]], sellos), como siempre.

Nunca vincula solo: el software sabe que la plata entró, pero quién decide **de qué orden es** sigue
siendo una persona.

## Modelo de datos
`AccountMovement` (`prisma/schema.prisma`):
- `source` (`MERCADOPAGO`), `externalId` (id del pago en MP), `amount` (CHECK > 0), `receivedAt`.
  - `@@unique([tenantId, source, externalId])` hace idempotente al importador.
- `payerName`, `payerDocument`, `description`: el pagador, cuando MP lo dice.
- `raw`: el pago de MP completo, para conciliar después lo que hoy no se mapea.
- `status`: `UNMATCHED` (en la bandeja), `LINKED` o `IGNORED` (no es una venta; se puede restaurar).
- `orderId`, **`orderPaymentId @unique`** (la fila del libro que generó), `linkedById/At`,
  `ignoredById/At`, `ignoreNote`.

En `TenantConfig` se agregan dos campos. Van los dos o ninguno (CHECK). Ver [[TenantConfig]].
- `mercadoPagoAccessToken`, cifrado.
- `mercadoPagoUserId`: lo escribe el server.

## Qué es una transferencia entrante
MP no documenta estos pagos. El criterio (`modules/payments/movements/lib/mercadopago.js`) sale de una transferencia
real de banco a CVU hecha el 2026-10-01 y comparada con el resto de la búsqueda:

| Pago | `point_of_interaction` | `collector` | ¿Se importa? |
|---|---|---|---|
| Transferencia recibida (banco → CVU) | `PSP_TRANSFER` / `INTER_PSP`, `sub_unit: money_inflows` | la cuenta | **sí** |
| Pago hecho por la cuenta | `PSP_TRANSFER` / `INTRA_PSP`, `sub_unit: money_outflows` | otro | no |
| Carga de saldo de un usuario de prueba | `UNSPECIFIED` | la cuenta | no |

Se importa si cumple las cuatro: `status: approved`, `collector_id` igual a `mercadoPagoUserId`, tipo
`PSP_TRANSFER` y `sub_unit: money_inflows`.

> [!warning] `operation_type` no sirve para filtrar
> La transferencia real vino como `account_fund`, igual que las cargas de saldo de prueba. Lo que la
> distingue es `point_of_interaction`.

> [!note] El pagador puede ser el propio titular
> En la transferencia de prueba, `payer.id === collector_id` y `bank_info.payer` vino todo en null.
> Ahí `payerName`/`payerDocument` quedan en null. **Pendiente:** confirmar con una transferencia de un
> tercero si MP trae su nombre o CUIT.

## Reglas de negocio / invariantes
- **Importar** (`modules/payments/movements/use-cases/import.js`):
  - Ventana: desde `max(receivedAt) − 1 día` hasta ahora. La primera corrida trae los últimos 3 días,
    no la historia entera: una cuenta personal tiene miles de pagos.
  - Pagina contra `paging.total`, porque MP puede devolver menos de lo que se le pide.
  - `createMany({ skipDuplicates })`: el cron y el botón "Actualizar" pueden correr a la vez sin duplicar.
- **Vincular** (`modules/payments/movements/use-cases/link.js`):
  - El monto es el del movimiento; no se elige.
  - Si supera lo que falta cobrar → 409 `MOVEMENT_EXCEEDS_PENDING`. Esto también evita contar dos veces
    una transferencia que alguien ya confirmó a mano con `confirmTransfer`.
  - Canal siempre `TRANSFER`.
  - `kind` es `DEPOSIT` si la orden tiene seña pendiente y el movimiento no la salda entera; si no,
    `PAYMENT`.
  - Los sellos (`depositConfirmed*`, `transferConfirmed*`, `paymentConfirmed*`) se ponen solo si el
    movimiento efectivamente cubre lo que sellan. Un pago parcial cobra lo suyo y no sella.
  - Corre dentro de `applyPayments` vía `afterCreate`: el cobro, la caja y el `LINKED` entran juntos o
    no entra ninguno. El `where: { status: "UNMATCHED" }` del update es el guard contra dos vínculos
    simultáneos.
  - Con caja habilitada y sin turno abierto da 409 `CASH_SESSION_NOT_OPEN`, como cualquier cobro, y el
    movimiento sigue en la bandeja.
- **Candidatos** (`modules/payments/movements/use-cases/candidates.js`):
  - Deterministas: órdenes no canceladas, con saldo, creadas entre 7 días antes y 1 hora después de la
    transferencia.
  - Solo entran las que se pueden vincular (que deben al menos lo que entró).
  - Puntaje: monto exacto (`AMOUNT_EXACT`), nombre compartido entre pagador y `contactName` (`NAME`) y
    cercanía en el tiempo.
- **Sin desvincular en la v1.** Tampoco se puede deshacer un `confirmTransfer`; un error se corrige
  igual que hoy.

## Endpoints
Todos con `verifyToken` y `requirePermission(ORDENES)`, el mismo permiso que los `confirm-*`.

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/movements?status=&from=&to=&limit=&offset=` | Bandeja. No trae `raw` |
| GET | `/movements/:id` | Detalle + `candidates` (solo si está `UNMATCHED`) |
| POST | `/movements/:id/link` `{ orderId }` | Vincula; devuelve la orden |
| POST | `/movements/:id/ignore` `{ note? }` | `UNMATCHED` → `IGNORED` |
| POST | `/movements/:id/restore` | `IGNORED` → `UNMATCHED` |
| POST | `/movements/sync` | Importa ya. `movementSyncLimiter`: 6/min por tenant en prod |

`GET /orders/:id/payments` trae en cada fila el `movement` que la originó, o null.

## Disparadores
No hay scheduler en el proceso (ver [[Caja]]):
- `scripts/import-mp-movements.js` en el crontab del host cada 2 minutos. Acepta `--tenant=slug` y
  `--dry-run`. En local se corre con `pnpm movements:import`; en producción con `node`, porque la imagen
  no trae pnpm. Ver `docs/DEPLOY.md` §9.
- `POST /movements/sync`.

## Integraciones externas
Mercado Pago:
- `GET /v1/payments/search`, con el SDK y el token del tenant.
- `GET /users/me` al guardar el token (`shared/infra/mercadopago-account.js`). Rechaza los usuarios de prueba
  (`MERCADOPAGO_TEST_ACCOUNT`), la trampa en la que se cayó al probarlo.

## Preguntas abiertas / mejoras candidatas
- Qué trae `payer` en una transferencia de un tercero, y si `forward_data.concept` lleva el concepto que
  escribe quien transfiere.
- Vinculación automática cuando el match es único, o un ranking con IA detrás de `suggestCandidates`.
  Solo con datos reales que muestren que lo determinista no alcanza.
- Desvincular.
