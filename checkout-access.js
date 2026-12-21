const CHECKOUT_OFFERS = Object.freeze({
  'ebook-idea': {
    label: "Ebook « De l’Idée au Plan »",
    stripeUrl: 'https://buy.stripe.com/00w4gzdzJd5398s8XYgw00j',
    paymentTag: "De l'Idée au Plan- Acheteur",
  },
  'ebook-human': {
    label: 'Ebook « Vos Compétences Humaines Invisibles »',
    stripeUrl: 'https://buy.stripe.com/6oUdR9fHR7KJ70kfmmgw00k',
    paymentTag: 'Vos Compétences Humaines-Acheteur',
  },
  'ebook-bundle': {
    label: 'Les deux ebooks',
    stripeUrl: 'https://buy.stripe.com/28EbJ18fp3utckE7TUgw00l',
    paymentTag: 'Offre groupée-Acheteur',
  },
  'pack-discovery': {
    label: 'Pack Découverte',
    stripeUrl: 'https://buy.stripe.com/5kQfZh2V5e97ckEa22gw00m',
    paymentTag: 'Pack Découverte-Acheteur',
  },
  'pack-complete': {
    label: 'Pack Complet',
    stripeUrl: 'https://buy.stripe.com/dRm9ATcvFe970BWeiigw00n',
    paymentTag: 'Pack Complet-Acheteur',
  },
  'pack-complete-3x': {
    label: 'Pack Complet — paiement en trois fois',
    stripeUrl: 'https://buy.stripe.com/aFa9AT67h3ut1G00rsgw00o',
    paymentTag: 'Pack Complet-Acheteur',
  },
});

const EU_COUNTRY_CODES = new Set([
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR',
  'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO',
  'SE', 'SI', 'SK',
]);
const ACCESS_CHOICE_VERSION = 'access-choice-v3';
const IMMEDIATE_ACCESS_CONSENT =
  'Je demande l’accès immédiat aux contenus numériques et renonce expressément au délai légal de rétractation de 14 jours, si le droit français s’applique.';
const VALID_RESIDENCE_COUNTRIES = new Set([...EU_COUNTRY_CODES, 'CH', 'OTHER']);
const VALID_ACCESS_CHOICES = new Set(['immediate', 'after-14-days']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validateAccessChoice(input = {}) {
  const offerKey = String(input.offerKey || '');
  const residenceCountry = String(input.residenceCountry || '');
  const requestedAccessChoice = String(input.accessChoice || '');

  if (!Object.hasOwn(CHECKOUT_OFFERS, offerKey)) {
    throw Object.assign(new Error('offre_invalide'), { statusCode: 400 });
  }
  if (!VALID_RESIDENCE_COUNTRIES.has(residenceCountry)) {
    throw Object.assign(new Error('pays_requis'), { statusCode: 400 });
  }
  const isEUResident = EU_COUNTRY_CODES.has(residenceCountry);
  if (!isEUResident && requestedAccessChoice !== 'immediate') {
    throw Object.assign(new Error('choix_delai_reserve_ue'), { statusCode: 400 });
  }
  const accessChoice = isEUResident ? requestedAccessChoice : 'immediate';
  if (!VALID_ACCESS_CHOICES.has(accessChoice)) {
    throw Object.assign(new Error('choix_acces_requis'), { statusCode: 400 });
  }
  if (accessChoice === 'immediate' && isEUResident && input.acknowledged !== true) {
    throw Object.assign(new Error('accord_acces_immediat_requis'), { statusCode: 400 });
  }

  return {
    offerKey,
    residenceCountry,
    accessChoice,
    consentText: accessChoice === 'immediate' && isEUResident ? IMMEDIATE_ACCESS_CONSENT : null,
    consentVersion: ACCESS_CHOICE_VERSION,
  };
}

function buildCheckoutUrl(offerKey, choiceId) {
  const offer = CHECKOUT_OFFERS[offerKey];
  if (!offer || !UUID_PATTERN.test(String(choiceId || ''))) {
    throw new Error('reference_achat_invalide');
  }

  const url = new URL(offer.stripeUrl);
  url.searchParams.set('client_reference_id', choiceId);
  return url.toString();
}

async function linkChoiceToStripeSession(db, session, product) {
  const choiceId = String(session && session.client_reference_id || '');
  const sessionId = String(session && session.id || '');
  if (!UUID_PATTERN.test(choiceId) || !sessionId) return false;

  const choiceResult = await db.query(
    `SELECT offer_key
     FROM checkout_access_choices
     WHERE id = $1 AND stripe_session_id IS NULL`,
    [choiceId]
  );
  const offer = CHECKOUT_OFFERS[choiceResult.rows && choiceResult.rows[0] && choiceResult.rows[0].offer_key];
  if (!offer || !product || offer.paymentTag !== product.tag) return false;

  const billingCountry = String(
    session.customer_details && session.customer_details.address &&
    session.customer_details.address.country || ''
  ).toUpperCase() || null;
  const result = await db.query(
    `UPDATE checkout_access_choices
     SET stripe_session_id = $2,
         stripe_billing_country = $3,
         payment_completed_at = NOW()
     WHERE id = $1 AND stripe_session_id IS NULL`,
    [choiceId, sessionId, billingCountry]
  );
  return result.rowCount === 1;
}

module.exports = {
  ACCESS_CHOICE_VERSION,
  CHECKOUT_OFFERS,
  EU_COUNTRY_CODES,
  IMMEDIATE_ACCESS_CONSENT,
  buildCheckoutUrl,
  linkChoiceToStripeSession,
  validateAccessChoice,
};
