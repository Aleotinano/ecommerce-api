# Checklist E2E — ciclo de una orden de la tienda

Recorrido manual, con la tienda y el panel levantados, de una orden que entra por el
storefront hasta que se entrega. Es la tarea 16 de [AUDIT.md](AUDIT.md) §g.

La versión automática del mismo recorrido es `tests/order-cycle-e2e.test.js`. Este
checklist existe para lo que el test no ve: que el **front** muestre lo que el
backend dice (motivos de bloqueo, botones habilitados, seguimiento del cliente).

## El ciclo, en una línea

```
Tienda: confirmar pedido ──► NEW ──(destrabar la plata, si hace falta)──► Preparar ──► Lista ──► Entregada
                              └────────────── Cancelar (en cualquier punto antes de entregar) ──────────────┘
```

- **No hay paso de "revisar".** Apretar *Preparar* es aceptar la orden: queda sellado
  quién y cuándo (`reviewedById` / `reviewedAt`).
- **Nada avanza solo.** Confirmar la seña o la transferencia deja la orden en `NEW`
  con `canProduce: true`; alguien tiene que apretar *Preparar*.
- **Lista es opcional**: `PROCESSING → COMPLETED` es válido.
- **Preparar descuenta el stock**, y cancelar una orden aceptada lo devuelve.
- **Entregada cobra lo que falta en efectivo** y la orden termina `PAID_IN_FULL`. El
  resto por transferencia no: tiene que estar confirmado antes, o *Entregada* rebota con
  `TRANSFER_NOT_CONFIRMED`.

Qué bloquea *Preparar* (lo devuelve `GET /orders/:id` en `blockers` y el `PATCH` rebota
con el mismo código, 409):

| Código | Cuándo | Cómo se destraba |
|---|---|---|
| `DEPOSIT_NOT_CONFIRMED` | El tenant pide seña y no se cobró | `POST /orders/:id/confirm-deposit` |
| `TRANSFER_NOT_CONFIRMED` | Sin seña, pago por transferencia y no entró | `POST /orders/:id/confirm-transfer` |
| `FULFILLMENT_INCOMPLETE` | Falta método de entrega o de pago (no pasa con el checkout de la tienda) | `POST /orders/:id/review` con `fulfillment` |
| `ADDRESS_MISSING` | Envío sin dirección ni link de Maps | idem |

## Preparación

- [ ] Backend y fronts levantados (ver [TESTEO_DESDE_LOCALHOST.md](TESTEO_DESDE_LOCALHOST.md)).
- [ ] Un tenant **con seña** (`depositEnabled: true`, p. ej. 50 %) y otro **sin seña**,
      o cambiar el flag entre escenarios desde Configuración.
- [ ] Un usuario de panel con permiso de órdenes.
- [ ] Una ventana de incógnito para la tienda (compra como invitado, sin cuenta).

## Escenario A — con seña, por transferencia

1. [ ] En la tienda, agregar un producto y confirmar con **Retiro** + **Transferencia**,
       nombre y teléfono.
2. [ ] La pantalla de confirmación muestra el total del server, el monto de la seña y
       el link de seguimiento. Guardar el link.
3. [ ] En el panel la orden aparece **Nueva**, con el motivo *seña sin confirmar* y
       *Preparar* deshabilitado. No aparece ningún botón ni aviso de "revisar".
4. [ ] (Si el front lo permite) forzar *Preparar*: el error es `DEPOSIT_NOT_CONFIRMED`,
       no `ORDER_NOT_REVIEWED`.
5. [ ] *Confirmar seña*. La orden **sigue en Nueva**, el pago pasa a *seña cobrada* y
       *Preparar* se habilita.
6. [ ] *Preparar* → **Preparando**. En el detalle, la aceptación figura a nombre de
       quien apretó, y el stock del producto bajó.
7. [ ] *Lista* → **Lista**.
8. [ ] *Entregada* rebota con `TRANSFER_NOT_CONFIRMED`: falta el resto de la
       transferencia. *Confirmar transferencia* y después *Entregada* → **Entregada**. El
       pago queda **cobrado completo** y el libro tiene la seña + el resto por
       transferencia.
9. [ ] El link de seguimiento muestra *Completada* y el timeline con cada paso, sin
       datos internos (origen, aceptación). Ojo: la **nota** de cada cambio de estado
       sí le llega al cliente, así que no se usa para comentarios internos.

## Escenario B — sin seña, en efectivo

1. [ ] Confirmar en la tienda con **Retiro** + **Efectivo**.
2. [ ] En el panel la orden está **Nueva**, sin motivos de bloqueo y con *Preparar*
       habilitado desde el primer momento.
3. [ ] *Preparar* → *Entregada* (saltando *Lista*). El pago queda **cobrado completo**
       por efectivo.

## Escenario C — sin seña, por transferencia

1. [ ] Confirmar con **Transferencia**.
2. [ ] El panel muestra *transferencia sin confirmar*; *Preparar* deshabilitado.
3. [ ] (Opcional) adjuntar el comprobante y *Confirmar transferencia*, con o sin
       monto distinto al esperado.
4. [ ] *Preparar* se habilita; seguir hasta *Entregada*.

## Escenario D — envío a domicilio

1. [ ] Confirmar con **Envío**, dirección y (si el tenant tiene escalones) costo de
       envío. El total de la tienda incluye el envío.
2. [ ] En el panel no aparecen acciones de despacho/vueltas (delivery está congelado).
3. [ ] *Preparar* → *Entregada* desde el panel completa la orden normalmente.

## Escenario E — cancelar

1. [ ] Una orden **Nueva**, sin seña ni aceptación: *Cancelar* funciona sin pedir nada.
2. [ ] Una orden **Preparando**: *Cancelar* también funciona.
3. [ ] Una orden **Entregada** no se puede cancelar ni volver atrás.
4. [ ] El seguimiento del cliente muestra *Cancelada*.

## Bordes que vale la pena tocar

- [ ] Doble click en *Preparar*: la segunda request no duplica el historial.
- [ ] Recargar el panel entre pasos: los motivos de bloqueo salen del server, no de
      estado local del front.
- [ ] Con el mail apagado (producción), los cambios de estado no fallan.
