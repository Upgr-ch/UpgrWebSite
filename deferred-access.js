function stripeObjectId(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value.id === 'string') return value.id;
  return null;
}

function isFullyRefundedCharge(charge) {
  if (!charge || typeof charge !== 'object') return false;
  if (charge.refunded === true) return true;
  const amount = Number(charge.amount);
  const amountRefunded = Number(charge.amount_refunded);
  return Number.isFinite(amount) && amount > 0 &&
    Number.isFinite(amountRefunded) && amountRefunded >= amount;
}

function subscriptionIdFromInvoice(invoice) {
  if (!invoice || typeof invoice !== 'object') return null;
  return stripeObjectId(invoice.subscription) ||
    stripeObjectId(invoice.parent?.subscription_details?.subscription) ||
    null;
}

async function markFullRefundAndCancelScheduledAccess(db, {
  chargeId,
  paymentIntentId,
  subscriptionId,
}) {
  if (!chargeId || (!paymentIntentId && !subscriptionId)) {
    throw new Error('identifiant_remboursement_incomplet');
  }

  await db.query(
    `INSERT INTO deferred_access_refunds
       (stripe_charge_id, stripe_payment_intent_id, stripe_subscription_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (stripe_charge_id) DO UPDATE
       SET stripe_payment_intent_id =
             COALESCE(EXCLUDED.stripe_payment_intent_id, deferred_access_refunds.stripe_payment_intent_id),
           stripe_subscription_id =
             COALESCE(EXCLUDED.stripe_subscription_id, deferred_access_refunds.stripe_subscription_id)`,
    [chargeId, paymentIntentId || null, subscriptionId || null]
  );

  const result = await db.query(
    `UPDATE deferred_access_grants
     SET cancelled_at = NOW(),
         cancellation_reason = 'stripe_full_refund',
         last_error = NULL
     WHERE granted_at IS NULL
       AND cancelled_at IS NULL
       AND (
         ($1::text IS NOT NULL AND stripe_payment_intent_id = $1)
         OR ($2::text IS NOT NULL AND stripe_subscription_id = $2)
       )`,
    [paymentIntentId || null, subscriptionId || null]
  );

  return { cancelledCount: result.rowCount || 0 };
}

module.exports = {
  isFullyRefundedCharge,
  markFullRefundAndCancelScheduledAccess,
  stripeObjectId,
  subscriptionIdFromInvoice,
};
