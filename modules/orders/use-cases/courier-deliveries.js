/**
 * «Mis envíos»: lo que ve el repartidor logueado. Solo sus pedidos, y solo lo que
 * todavía le toca: lo rendido ya no es asunto suyo.
 */
import prisma from "../../../shared/infra/prisma.js";
import { roundMoney } from "../../../shared/domain/price.js";
import {
  DELIVERY_STATES,
  ON_THE_WAY_STATES,
  collectionOf,
  deliveryStateOf,
} from "../delivery-state.js";
import { orderItemsInclude } from "../internal/query.js";
import { unsettledWhere } from "./settlement.js";

const byRunThenPosition = (a, b) =>
  a.deliveryRun.departedAt - b.deliveryRun.departedAt ||
  a.deliveryRunId - b.deliveryRunId ||
  a.runPosition - b.runPosition;

/**
 * - `onTheWay`: lo que salió y falta entregar, en el orden de la vuelta. Puede
 *   venir de más de una vuelta: nada impide salir con la próxima antes de
 *   terminar la anterior.
 * - `upcoming`: su vuelta «por salir» (hay una sola por cadete), o null.
 * - `delivered`: lo entregado sin rendir, con lo que trae por vía — la misma
 *   cuenta (`collectionOf`) contra la que se le toma la rendición.
 */
export async function getCourierDeliveries({ tenantId, courierId }) {
  const [active, delivered] = await Promise.all([
    prisma.order.findMany({
      where: {
        tenantId,
        courierId,
        fulfillmentMethod: "DELIVERY",
        deliveryRunId: { not: null },
        deliveredAt: null,
        status: { notIn: ["COMPLETED", "CANCELLED"] },
      },
      include: orderItemsInclude.include,
    }),
    prisma.order.findMany({
      where: unsettledWhere(tenantId, courierId),
      include: orderItemsInclude.include,
      orderBy: [{ deliveredAt: "asc" }, { id: "asc" }],
    }),
  ]);

  const onTheWay = active
    .filter((order) => ON_THE_WAY_STATES.includes(deliveryStateOf(order)))
    .sort(byRunThenPosition);

  const waiting = active
    .filter((order) => deliveryStateOf(order) === DELIVERY_STATES.ASSIGNED)
    .sort((a, b) => a.runPosition - b.runPosition);

  const total = { CASH: 0, TRANSFER: 0 };
  for (const order of delivered) {
    const collect = collectionOf(order);
    total.CASH = roundMoney(total.CASH + collect.CASH);
    total.TRANSFER = roundMoney(total.TRANSFER + collect.TRANSFER);
  }

  return {
    onTheWay,
    upcoming: waiting.length ? { run: waiting[0].deliveryRun, orders: waiting } : null,
    delivered: { orders: delivered, total },
  };
}
