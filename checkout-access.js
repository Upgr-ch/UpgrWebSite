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

const EU_RESIDENCE_VALUES = new Set(['FR', 'EU']);
const ACCESS_DELAY_TAG = 'Accès différé 14 jours';
const ACCESS_DELAY_DAYS = 14;
const ACCESS_CHOICE_VERSION = 'access-choice-v4';
const IMMEDIATE_ACCESS_CONSENT =
  'Je demande l’accès immédiat aux contenus numériques et renonce expressément au délai légal de rétractation de 14 jours, si le droit français s’applique.';
const VALID_RESIDENCE_COUNTRIES = new Set([...EU_RESIDENCE_VALUES, 'CH']);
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
  const isEUResident = EU_RESIDENCE_VALUES.has(residenceCountry);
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
  if (!UUID_PATTERN.test(choiceId) || !sessionId) return null;

  const choiceResult = await db.query(
    `SELECT id, offer_key, residence_country, access_choice, stripe_session_id, payment_completed_at
     FROM checkout_access_choices
     WHERE id = $1`,
    [choiceId]
  );
  let choice = choiceResult.rows && choiceResult.rows[0];
  const offer = CHECKOUT_OFFERS[choice && choice.offer_key];
  if (!offer || !product || offer.paymentTag !== product.tag) return null;
  if (choice.stripe_session_id && choice.stripe_session_id !== sessionId) return null;

  if (!choice.stripe_session_id) {
    const billingCountry = String(
      session.customer_details && session.customer_details.address &&
      session.customer_details.address.country || ''
    ).toUpperCase() || null;
    const result = await db.query(
      `UPDATE checkout_access_choices
       SET stripe_session_id = $2,
           stripe_billing_country = $3,
           payment_completed_at = NOW()
       WHERE id = $1 AND stripe_session_id IS NULL
       RETURNING id, offer_key, residence_country, access_choice, stripe_session_id, payment_completed_at`,
      [choiceId, sessionId, billingCountry]
    );
    choice = result.rows && result.rows[0];
    if (!choice) {
      const retry = await db.query(
        `SELECT id, offer_key, residence_country, access_choice, stripe_session_id, payment_completed_at
         FROM checkout_access_choices
         WHERE id = $1 AND stripe_session_id = $2`,
        [choiceId, sessionId]
      );
      choice = retry.rows && retry.rows[0];
    }
  }

  if (!choice) return null;
  return {
    offerKey: choice.offer_key,
    residenceCountry: choice.residence_country,
    accessChoice: choice.access_choice,
    stripeSessionId: choice.stripe_session_id,
    paymentCompletedAt: choice.payment_completed_at,
  };
}

function isDelayedAccessChoice(choice) {
  return Boolean(
    choice &&
    EU_RESIDENCE_VALUES.has(choice.residenceCountry || choice.residence_country) &&
    (choice.accessChoice || choice.access_choice) === 'after-14-days'
  );
}

module.exports = {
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
};
