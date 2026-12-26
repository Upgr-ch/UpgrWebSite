const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ACCESS_DELAY_DAYS,
  ACCESS_DELAY_TAG,
  ACCESS_CHOICE_VERSION,
  CHECKOUT_OFFERS,
  EU_RESIDENCE_VALUES,
  IMMEDIATE_ACCESS_CONSENT,
  buildCheckoutUrl,
  isDelayedAccessChoice,
  linkChoiceToStripeSession,
  validateAccessChoice,
} = require('../checkout-access');

test('all six existing Stripe offers are available for the choice step', () => {
  assert.deepEqual(Object.keys(CHECKOUT_OFFERS).sort(), [
    'ebook-bundle',
    'ebook-human',
    'ebook-idea',
    'pack-complete',
    'pack-complete-3x',
    'pack-discovery',
  ]);
  for (const offer of Object.values(CHECKOUT_OFFERS)) {
    assert.equal(new URL(offer.stripeUrl).hostname, 'buy.stripe.com');
  }
});

test('all public sales pages route every Stripe button through the choice step in preview', () => {
  const pages = [
    'ebook.html',
    'l-art-de-transmettre.html',
    'upgr/vente-edouard.html',
    'upgr/vente-eugene.html',
    'upgr/vente-masterclass1.html',
    'upgr/vente-masterclass2.html',
    'upgr/vente-pack-masterclasses.html',
  ];
  const configuredUrls = new Set(Object.values(CHECKOUT_OFFERS).map((offer) => offer.stripeUrl));

  for (const page of pages) {
    const html = fs.readFileSync(path.join(__dirname, '..', page), 'utf8');
    const links = [...html.matchAll(/https:\/\/buy\.stripe\.com\/[A-Za-z0-9]+/g)].map(([url]) => url);
    if (links.length === 0) continue;
    assert.match(html, /checkout-link-interceptor\.js/, `${page} must load the checkout choice handler`);
    for (const link of links) {
      assert.ok(configuredUrls.has(link), `${page} contains an unconfigured Stripe link`);
    }
  }
});

test('the residence selector offers Switzerland first, then France and the rest of the EU', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'checkout-choice.html'), 'utf8');
  assert.match(html, /id="access-choice-options" hidden/);
  assert.match(html, /délai légal de rétractation de 14 jours/i);
  assert.match(html, /renonce expressément au délai légal de rétractation de 14 jours/i);
  assert.match(html, /value="FR">France/);
  assert.match(html, /value="EU">Autre pays de l’Union européenne/);
  assert.match(html, /value="CH">Suisse/);
  assert.ok(html.indexOf('value="CH">Suisse') < html.indexOf('value="FR">France'));
  assert.ok(html.indexOf('value="FR">France') < html.indexOf('value="EU">Autre pays de l’Union européenne'));
  assert.equal([...html.matchAll(/<option value="(?:FR|EU|CH)"/g)].length, 3);
  assert.deepEqual([...EU_RESIDENCE_VALUES].sort(), ['EU', 'FR']);
});

test('immediate access requires an explicit acknowledgement and stores its exact wording', () => {
  assert.throws(
    () => validateAccessChoice({
      offerKey: 'pack-discovery',
      residenceCountry: 'FR',
      accessChoice: 'immediate',
      acknowledged: false,
    }),
    (error) => error.message === 'accord_acces_immediat_requis'
  );

  const choice = validateAccessChoice({
    offerKey: 'pack-discovery',
    residenceCountry: 'FR',
    accessChoice: 'immediate',
    acknowledged: true,
  });
  assert.equal(choice.consentText, IMMEDIATE_ACCESS_CONSENT);
  assert.equal(choice.consentVersion, ACCESS_CHOICE_VERSION);
});

test('delayed access is accepted without recording an immediate-access waiver', () => {
  const choice = validateAccessChoice({
    offerKey: 'ebook-idea',
    residenceCountry: 'EU',
    accessChoice: 'after-14-days',
    acknowledged: false,
  });
  assert.equal(choice.residenceCountry, 'EU');
  assert.equal(choice.accessChoice, 'after-14-days');
  assert.equal(choice.consentText, null);
});

test('one shared delay tag covers the packs and ebooks for 14 days', () => {
  assert.equal(ACCESS_DELAY_TAG, 'Accès différé 14 jours');
  assert.equal(ACCESS_DELAY_DAYS, 14);
  assert.equal(isDelayedAccessChoice({ residenceCountry: 'FR', accessChoice: 'after-14-days' }), true);
  assert.equal(isDelayedAccessChoice({ residenceCountry: 'EU', accessChoice: 'after-14-days' }), true);
  assert.equal(isDelayedAccessChoice({ residenceCountry: 'CH', accessChoice: 'after-14-days' }), false);
  assert.equal(isDelayedAccessChoice({ residenceCountry: 'FR', accessChoice: 'immediate' }), false);
});

test('Swiss residents receive immediate access without a delay choice or waiver', () => {
  const choice = validateAccessChoice({
    offerKey: 'ebook-idea',
    residenceCountry: 'CH',
    accessChoice: 'immediate',
    acknowledged: false,
  });
  assert.equal(choice.accessChoice, 'immediate');
  assert.equal(choice.consentText, null);
  assert.throws(
    () => validateAccessChoice({
      offerKey: 'ebook-idea',
      residenceCountry: 'CH',
      accessChoice: 'after-14-days',
      acknowledged: false,
    }),
    (error) => error.message === 'choix_delai_reserve_ue'
  );
  assert.throws(
    () => validateAccessChoice({
      offerKey: 'ebook-idea',
      residenceCountry: 'OTHER',
      accessChoice: 'after-14-days',
      acknowledged: false,
    }),
    (error) => error.message === 'pays_requis'
  );
});

test('EU immediate access still requires explicit acknowledgement', () => {
  assert.throws(
    () => validateAccessChoice({
      offerKey: 'ebook-idea',
      residenceCountry: 'EU',
      accessChoice: 'immediate',
      acknowledged: false,
    }),
    (error) => error.message === 'accord_acces_immediat_requis'
  );
});

test('checkout URL carries the consent record ID as Stripe client_reference_id', () => {
  const choiceId = '7696b93e-74c8-4bb7-9118-48c18f4ec845';
  const url = new URL(buildCheckoutUrl('pack-complete', choiceId));
  assert.equal(url.hostname, 'buy.stripe.com');
  assert.equal(url.searchParams.get('client_reference_id'), choiceId);
});

test('completed Stripe session is linked to the matching choice record', async () => {
  const choiceId = '7696b93e-74c8-4bb7-9118-48c18f4ec845';
  const queries = [];
  const linked = await linkChoiceToStripeSession({
    async query(sql, params) {
      queries.push({ sql, params });
      if (/SELECT id, offer_key/.test(sql)) {
        return {
          rowCount: 1,
          rows: [{
            id: choiceId,
            offer_key: 'pack-complete',
            residence_country: 'FR',
            access_choice: 'after-14-days',
            stripe_session_id: null,
            payment_completed_at: null,
          }],
        };
      }
      return {
        rowCount: 1,
        rows: [{
          id: choiceId,
          offer_key: 'pack-complete',
          residence_country: 'FR',
          access_choice: 'after-14-days',
          stripe_session_id: 'cs_test_example',
          payment_completed_at: '2026-12-26T10:00:00.000Z',
        }],
      };
    },
  }, {
    id: 'cs_test_example',
    client_reference_id: choiceId,
    customer_details: { address: { country: 'FR' } },
  }, { tag: 'Pack Complet-Acheteur' });

  assert.equal(linked.accessChoice, 'after-14-days');
  assert.equal(linked.residenceCountry, 'FR');
  assert.equal(linked.stripeSessionId, 'cs_test_example');
  assert.match(queries[0].sql, /SELECT id, offer_key/);
  assert.match(queries[1].sql, /UPDATE checkout_access_choices/);
  assert.deepEqual(queries[1].params, [choiceId, 'cs_test_example', 'FR']);
});

test('unknown or already linked choice IDs do not overwrite a record', async () => {
  const linked = await linkChoiceToStripeSession({
    async query(sql) {
      if (/SELECT id, offer_key/.test(sql)) return { rowCount: 0, rows: [] };
      return { rowCount: 0, rows: [] };
    },
  }, {
    id: 'cs_test_example',
    client_reference_id: '7696b93e-74c8-4bb7-9118-48c18f4ec845',
  }, { tag: 'Pack Complet-Acheteur' });
  assert.equal(linked, null);
});

test('a choice cannot be linked to a different product payment', async () => {
  const linked = await linkChoiceToStripeSession({
    async query(sql) {
      if (/SELECT id, offer_key/.test(sql)) {
        return {
          rowCount: 1,
          rows: [{
            offer_key: 'pack-complete',
            residence_country: 'FR',
            access_choice: 'after-14-days',
            stripe_session_id: null,
          }],
        };
      }
      throw new Error('a mismatched product must not be linked');
    },
  }, {
    id: 'cs_test_example',
    client_reference_id: '7696b93e-74c8-4bb7-9118-48c18f4ec845',
  }, { tag: 'Pack Découverte-Acheteur' });
  assert.equal(linked, null);
});

test('a duplicate Stripe webhook can retrieve the same delayed choice', async () => {
  const linked = await linkChoiceToStripeSession({
    async query() {
      return {
        rowCount: 1,
        rows: [{
          offer_key: 'ebook-idea',
          residence_country: 'EU',
          access_choice: 'after-14-days',
          stripe_session_id: 'cs_test_example',
          payment_completed_at: '2026-12-26T10:00:00.000Z',
        }],
      };
    },
  }, {
    id: 'cs_test_example',
    client_reference_id: '7696b93e-74c8-4bb7-9118-48c18f4ec845',
  }, { tag: "De l'Idée au Plan- Acheteur" });

  assert.equal(linked.accessChoice, 'after-14-days');
  assert.equal(linked.stripeSessionId, 'cs_test_example');
});
