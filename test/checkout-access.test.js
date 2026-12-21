const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  ACCESS_CHOICE_VERSION,
  CHECKOUT_OFFERS,
  EU_COUNTRY_CODES,
  IMMEDIATE_ACCESS_CONSENT,
  buildCheckoutUrl,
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

test('the access choice follows residence selection and states the 14-day withdrawal waiver', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'checkout-choice.html'), 'utf8');
  assert.match(html, /id="access-choice-options" hidden/);
  assert.match(html, /délai légal de rétractation de 14 jours/i);
  assert.match(html, /renonce expressément au délai légal de rétractation de 14 jours/i);
  for (const countryCode of EU_COUNTRY_CODES) {
    assert.match(html, new RegExp(`value="${countryCode}" data-eu="true"`));
  }
  assert.match(html, /value="OTHER">Autre pays hors UE/);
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
    residenceCountry: 'DE',
    accessChoice: 'after-14-days',
    acknowledged: false,
  });
  assert.equal(choice.residenceCountry, 'DE');
  assert.equal(choice.accessChoice, 'after-14-days');
  assert.equal(choice.consentText, null);
});

test('Swiss and non-EU residents cannot select the 14-day option', () => {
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
    (error) => error.message === 'choix_delai_reserve_ue'
  );
  const outsideEU = validateAccessChoice({
    offerKey: 'ebook-idea',
    residenceCountry: 'OTHER',
    accessChoice: 'immediate',
    acknowledged: false,
  });
  assert.equal(outsideEU.accessChoice, 'immediate');
  assert.equal(outsideEU.consentText, null);
});

test('all 27 EU member states are in the configured residence group', () => {
  assert.equal(EU_COUNTRY_CODES.size, 27);
  assert.ok(EU_COUNTRY_CODES.has('FR'));
  assert.ok(EU_COUNTRY_CODES.has('DE'));
  assert.ok(!EU_COUNTRY_CODES.has('CH'));
  assert.ok(!EU_COUNTRY_CODES.has('GB'));
});

test('EU immediate access still requires explicit acknowledgement', () => {
  assert.throws(
    () => validateAccessChoice({
      offerKey: 'ebook-idea',
      residenceCountry: 'DE',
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
      if (/SELECT offer_key/.test(sql)) return { rowCount: 1, rows: [{ offer_key: 'pack-complete' }] };
      return { rowCount: 1, rows: [] };
    },
  }, {
    id: 'cs_test_example',
    client_reference_id: choiceId,
    customer_details: { address: { country: 'FR' } },
  }, { tag: 'Pack Complet-Acheteur' });

  assert.equal(linked, true);
  assert.match(queries[0].sql, /SELECT offer_key/);
  assert.match(queries[1].sql, /UPDATE checkout_access_choices/);
  assert.deepEqual(queries[1].params, [choiceId, 'cs_test_example', 'FR']);
});

test('unknown or already linked choice IDs do not overwrite a record', async () => {
  const linked = await linkChoiceToStripeSession({
    async query(sql) {
      if (/SELECT offer_key/.test(sql)) return { rowCount: 0, rows: [] };
      return { rowCount: 0, rows: [] };
    },
  }, {
    id: 'cs_test_example',
    client_reference_id: '7696b93e-74c8-4bb7-9118-48c18f4ec845',
  }, { tag: 'Pack Complet-Acheteur' });
  assert.equal(linked, false);
});

test('a choice cannot be linked to a different product payment', async () => {
  const linked = await linkChoiceToStripeSession({
    async query() {
      return { rowCount: 1, rows: [{ offer_key: 'pack-complete' }] };
    },
  }, {
    id: 'cs_test_example',
    client_reference_id: '7696b93e-74c8-4bb7-9118-48c18f4ec845',
  }, { tag: 'Pack Découverte-Acheteur' });
  assert.equal(linked, false);
});
