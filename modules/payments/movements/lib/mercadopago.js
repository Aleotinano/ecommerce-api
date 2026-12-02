/**
 * Qué pago de Mercado Pago es una transferencia que ENTRÓ, y cómo se traduce a un
 * `AccountMovement`. Puro: sin DB ni red, para poder testearlo contra las formas
 * reales que devuelve `/v1/payments/search`.
 *
 * MP no documenta estos pagos. El criterio sale de una transferencia real de banco
 * a CVU (2026-10-01) comparada con lo que trae la misma búsqueda al lado:
 *
 * - La transferencia: `point_of_interaction.type: "PSP_TRANSFER"` con
 *   `business_info.sub_unit: "money_inflows"`, y `collector_id` = la cuenta.
 * - Los pagos que hace la cuenta también son `PSP_TRANSFER`, pero `money_outflows`,
 *   y la cuenta figura como `payer_id`, no como collector.
 * - **`operation_type` no sirve:** la transferencia vino como `"account_fund"`, lo
 *   mismo que las cargas de saldo de los usuarios de prueba (que traen
 *   `point_of_interaction.type: "UNSPECIFIED"`).
 */

export function isIncomingTransfer(payment, mpUserId) {
  const poi = payment?.point_of_interaction;
  const collectorId = payment?.collector_id ?? payment?.collector?.id;

  return (
    payment?.status === "approved" &&
    collectorId != null &&
    String(collectorId) === String(mpUserId) &&
    poi?.type === "PSP_TRANSFER" &&
    poi?.business_info?.sub_unit === "money_inflows" &&
    Number(payment.transaction_amount) > 0
  );
}

/**
 * En una transferencia de banco a CVU el `payer` puede ser el propio titular
 * (`payer.id === collector_id`): así vino la de prueba. Ahí se deja el pagador en
 * null — mostrar al dueño de la cuenta como quien pagó es peor que no mostrar nada,
 * y además ensuciaría el match por nombre de los candidatos.
 */
function payerOf(payment) {
  const payer = payment.payer ?? {};
  const collectorId = payment.collector_id ?? payment.collector?.id;
  if (payer.id != null && String(payer.id) === String(collectorId)) {
    return { payerName: null, payerDocument: null };
  }

  const bankPayer = payment.point_of_interaction?.transaction_data?.bank_info?.payer;
  const fullName = [payer.first_name, payer.last_name].filter(Boolean).join(" ").trim();

  return {
    payerName: fullName || bankPayer?.long_name || null,
    payerDocument: payer.identification?.number || null,
  };
}

export function toMovement(payment, tenantId) {
  return {
    tenantId,
    source: "MERCADOPAGO",
    externalId: String(payment.id),
    amount: Number(payment.transaction_amount),
    receivedAt: new Date(payment.date_approved ?? payment.date_created),
    ...payerOf(payment),
    description: payment.point_of_interaction?.forward_data?.concept || null,
    raw: payment,
  };
}
