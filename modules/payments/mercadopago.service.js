import prisma from "../../shared/infra/prisma.js";
import {
  paymentClientFor,
  preferenceClientFor,
  verifyAccessToken,
} from "../../shared/infra/mercadopago-account.js";
import { getPaymentMethods, getReturnOptions, getValidityOptions } from "./lib/checkout-options.js";
import { getTenantMercadoPagoAccount } from "./lib/tenant-account.js";
import { createError } from "../../shared/utils/error.js";
import { DEFAULTS } from "../../config.js";
import { logger } from "../../shared/infra/logger.js";
import { OrderModel } from "../orders/orders.service.js";
import { orderExpiresAt } from "../orders/lib/expiry.js";
import { MONEY_EPS, paymentSummary } from "../orders/lib/state.js";

const log = logger.child({ module: "mercadopago" });

/** Lo que el webhook hizo con un aviso. Siempre se responde 200: MP no tiene que reintentar. */
export const WEBHOOK_RESULT = {
  IGNORED: "IGNORED",
  NOT_APPROVED: "NOT_APPROVED",
  ALREADY_RECORDED: "ALREADY_RECORDED",
  PAID: "PAID",
  PAID_ON_CANCELLED: "PAID_ON_CANCELLED",
};

// Un pedido ya aceptado no vence, pero se puede cancelar: un link eterno seguiría
// cobrándolo. Pedir otro es apretar de nuevo el botón del seguimiento.
const LINK_HOURS = 24;

const noteFor = (paymentId) => `Mercado Pago ${paymentId}`;

export const MercadoPagoModel = {
  /**
   * Qué cuenta quedó conectada. Mercado Pago autoriza la que esté abierta en el
   * navegador, a veces sin preguntar, y dos comercios terminaron cobrando en la misma
   * sin que nada lo dijera. Compartirla es válido (un dueño con dos tiendas): se avisa,
   * no se bloquea, y sin decir de qué otra tienda se trata.
   */
  async getAccount({ tenantId }) {
    const { accessToken, userId } = await getTenantMercadoPagoAccount(tenantId);

    const [check, others] = await Promise.all([
      verifyAccessToken(accessToken),
      prisma.tenantConfig.count({
        where: { mercadoPagoUserId: userId, tenantId: { not: tenantId } },
      }),
    ]);

    return {
      userId,
      nickname: check.ok ? check.nickname : null,
      email: check.ok ? check.email : null,
      usedByOtherStore: others > 0,
    };
  },

  /**
   * Link de pago del pedido detrás de un token de seguimiento. Sin cuenta de
   * cliente: el token del link es la prueba de que el pedido es de quien paga,
   * igual que para verlo.
   *
   * Se cobra lo que FALTA, en un solo ítem: así el envío, la seña ya pagada y
   * cualquier cobro previo quedan adentro sin repetir la cuenta del total, y el
   * webhook nunca ve un monto distinto del que la orden esperaba.
   *
   * El link vence con el pedido si todavía nadie lo aceptó, y si no a las 24 h.
   */
  async createCheckout({ tenantId, tenantSlug, token }) {
    const order = await OrderModel.getByTrackingToken({ tenantId, token });

    if (order.paymentMethod !== "MERCADOPAGO") {
      throw createError(
        "Este pedido no se paga con Mercado Pago",
        "PAYMENT_METHOD_NOT_MERCADOPAGO",
        409
      );
    }
    if (order.status === "CANCELLED") {
      throw createError("No se puede pagar un pedido cancelado", "ORDER_CANCELLED", 409);
    }

    const payments = await prisma.orderPayment.findMany({ where: { orderId: order.id } });
    const { pending } = paymentSummary(order, payments);

    if (pending <= MONEY_EPS) {
      throw createError("El pedido ya está pagado", "ORDER_ALREADY_PAID", 409);
    }

    const config = await prisma.tenantConfig.findUnique({
      where: { tenantId },
      select: { orderExpiryHours: true },
    });
    const now = new Date();
    const expiresAt =
      orderExpiresAt({ ...order, payments }, config?.orderExpiryHours) ??
      new Date(now.getTime() + LINK_HOURS * 60 * 60 * 1000);

    // Ya venció y el cron todavía no pasó: cobrarlo ahora es cobrar algo que se cancela
    // en minutos.
    if (expiresAt <= now) {
      throw createError("El pedido venció: ya no se puede pagar", "ORDER_CANCELLED", 409);
    }

    const account = await getTenantMercadoPagoAccount(tenantId);

    const body = {
      items: [
        {
          id: String(order.id),
          title: `Pedido #${order.id}`,
          quantity: 1,
          unit_price: pending,
          currency_id: "ARS",
        },
      ],
      external_reference: String(order.id),
      // El tenant va en la URL porque cada cuenta es de un comercio distinto: el
      // webhook necesita saber con qué token preguntarle a MP por el pago.
      notification_url: `${DEFAULTS.BASE_URL}/mercadopago/webhook/${tenantId}`,
      ...getReturnOptions(token, tenantSlug),
      payment_methods: getPaymentMethods(),
      ...getValidityOptions({ from: now, to: expiresAt }),
    };

    let preference;
    try {
      preference = await preferenceClientFor(account.accessToken).create({ body });
    } catch (error) {
      log.error({ err: error, orderId: order.id }, "no se pudo crear la preferencia");
      throw createError(
        "Mercado Pago no pudo generar el link de pago. Probá de nuevo en un rato",
        "PAYMENT_PROCESSING_ERROR",
        502
      );
    }

    await prisma.order.update({
      where: { id: order.id },
      data: { preferenceId: String(preference.id) },
    });

    return { initPoint: preference.init_point, amount: pending };
  },

  /**
   * Aviso de pago de Mercado Pago para un tenant.
   *
   * No se le cree al cuerpo del aviso: se le pregunta a MP por el pago con el token
   * del comercio. Un aviso inventado solo puede nombrar un pago que exista en ESA
   * cuenta, aprobado, cobrado por ese comercio y con una orden suya como
   * referencia; eso es lo que lo vuelve auténtico, sin un secreto por comercio.
   *
   * Cobrar no mueve el estado: el pedido sigue esperando que la casa lo acepte,
   * como cualquier otro. El cobro queda en el libro y eso evita que venza.
   *
   * Sobre un pedido cancelado se anota igual y sigue cancelado: la plata entró, y la
   * fila es lo que hace que el panel avise que hay que devolverla.
   */
  async handleWebhook({ tenantId, paymentId }) {
    let account;
    try {
      account = await getTenantMercadoPagoAccount(tenantId);
    } catch (error) {
      if (error.code !== "MERCADOPAGO_ACCOUNT_NOT_CONNECTED") throw error;
      log.warn({ tenantId, paymentId }, "aviso para un tenant sin cuenta conectada");
      return WEBHOOK_RESULT.IGNORED;
    }

    let payment;
    try {
      payment = await paymentClientFor(account.accessToken).get({ id: paymentId });
    } catch (error) {
      // Un 404 es un pago que esta cuenta no tiene: aviso inventado o de otra cuenta.
      // Cualquier otra cosa es MP sin responder, y ahí sí conviene que reintente.
      if (error?.status === 404) {
        log.warn({ tenantId, paymentId }, "aviso de un pago que la cuenta no tiene");
        return WEBHOOK_RESULT.IGNORED;
      }
      throw error;
    }

    if (String(payment.collector_id) !== String(account.userId)) {
      log.warn({ tenantId, paymentId }, "el pago no lo cobró la cuenta del comercio");
      return WEBHOOK_RESULT.IGNORED;
    }

    if (payment.status !== "approved") {
      log.info({ tenantId, paymentId, status: payment.status }, "pago no aprobado todavía");
      return WEBHOOK_RESULT.NOT_APPROVED;
    }

    const orderId = Number(payment.external_reference);
    const order = Number.isInteger(orderId)
      ? await prisma.order.findFirst({
          where: { id: orderId, tenantId },
          include: { payments: { select: { channel: true, note: true } } },
        })
      : null;

    if (!order) {
      log.warn({ tenantId, paymentId }, "pago aprobado sin una orden del tenant como referencia");
      return WEBHOOK_RESULT.IGNORED;
    }

    // MP repite el aviso aunque se le conteste 200 (y a veces manda dos a la vez):
    // la nota con el id del pago es lo que impide anotar el mismo cobro dos veces.
    const note = noteFor(payment.id);
    if (order.payments.some((p) => p.channel === "GATEWAY" && p.note === note)) {
      return WEBHOOK_RESULT.ALREADY_RECORDED;
    }

    const updated = await OrderModel.registerPayment({
      tenantId,
      orderId,
      kind: "PAYMENT",
      channel: "GATEWAY",
      amount: Number(payment.transaction_amount),
      note,
      allowCancelled: true,
    });

    await prisma.order.update({
      where: { id: orderId },
      data: { paymentId: String(payment.id) },
    });

    if (updated.status === "CANCELLED") {
      log.warn(
        { tenantId, orderId, paymentId, amount: payment.transaction_amount },
        "pago aprobado sobre un pedido cancelado: hay que devolverlo desde Mercado Pago"
      );
      return WEBHOOK_RESULT.PAID_ON_CANCELLED;
    }

    return WEBHOOK_RESULT.PAID;
  },
};
