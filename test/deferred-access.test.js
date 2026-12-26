const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isFullyRefundedCharge,
  markFullRefundAndCancelScheduledAccess,
  stripeObjectId,
  subscriptionIdFromInvoice,
} = require('../deferred-access');

test('Stripe identifiers are read from string and expanded object forms', () => {
  assert.equal(stripeObjectId('pi_example'), 'pi_example');
  assert.equal(stripeObjectId({ id: 'sub_example' }), 'sub_example');
  assert.equal(stripeObjectId(null), null);
});

test('only complete charge refunds cancel scheduled access', () => {
  assert.equal(isFullyRefundedCharge({ refunded: true }), true);
  assert.equal(isFullyRefundedCharge({ amount: 1000, amount_refunded: 1000 }), true);
  assert.equal(isFullyRefundedCharge({ amount: 1000, amount_refunded: 500 }), false);
  assert.equal(isFullyRefundedCharge(null), false);
});

test('subscription IDs are extracted from current and legacy Stripe invoice shapes', () => {
  assert.equal(subscriptionIdFromInvoice({ subscription: 'sub_legacy' }), 'sub_legacy');
  assert.equal(
    subscriptionIdFromInvoice({
      parent: { subscription_details: { subscription: { id: 'sub_current' } } },
    }),
    'sub_current'
  );
  assert.equal(subscriptionIdFromInvoice({}), null);
});

test('a full refund is recorded and cancels matching ungranted purchases only', async () => {
  const calls = [];
  const result = await markFullRefundAndCancelScheduledAccess({
    async query(sql, params) {
      calls.push({ sql, params });
      return { rowCount: calls.length === 2 ? 1 : 0 };
    },
  }, {
    chargeId: 'ch_example',
    paymentIntentId: 'pi_example',
    subscriptionId: 'sub_example',
  });

  assert.equal(result.cancelledCount, 1);
  assert.match(calls[0].sql, /INSERT INTO deferred_access_refunds/);
  assert.deepEqual(calls[0].params, ['ch_example', 'pi_example', 'sub_example']);
  assert.match(calls[1].sql, /granted_at IS NULL/);
  assert.match(calls[1].sql, /cancelled_at IS NULL/);
  assert.deepEqual(calls[1].params, ['pi_example', 'sub_example']);
});

test('refund cancellation requires a charge ID and a payment or subscription ID', async () => {
  await assert.rejects(
    markFullRefundAndCancelScheduledAccess({ query: async () => ({ rowCount: 0 }) }, {
      chargeId: 'ch_example',
    }),
    /identifiant_remboursement_incomplet/
  );
});
