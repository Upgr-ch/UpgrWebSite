(() => {
  const track = document.getElementById('reviews-track');
  const average = document.getElementById('reviews-average');
  const count = document.getElementById('reviews-count');
  const loadStatus = document.getElementById('reviews-load-status');
  const form = document.getElementById('review-request-form');
  const reviewForm = document.getElementById('review-submission-form');
  if (!track || !average || !count || !form) return;

  function starLabel(score) {
    const rounded = Math.round(Number(score) || 0);
    return `${'★'.repeat(rounded)}${'☆'.repeat(5 - rounded)}`;
  }

  function renderReview(review) {
    const card = document.createElement('article');
    card.className = 'review-card';
    card.setAttribute('role', 'listitem');

    const scores = document.createElement('div');
    scores.className = 'review-score-block';
    scores.setAttribute('aria-label', 'Notes de cet avis');
    [
      ['Note globale', review.note_globale],
      ['Intérêt', review.note_interet],
      ['Accessibilité', review.note_accessibilite],
      ['Plaisir', review.note_plaisir],
    ].forEach(([label, score]) => {
      const row = document.createElement('div');
      row.className = `review-score${label === 'Note globale' ? ' review-score--overall' : ''}`;

      const name = document.createElement('span');
      name.className = 'review-score-label';
      name.textContent = label;

      const stars = document.createElement('span');
      stars.className = 'review-score-stars';
      stars.textContent = starLabel(score);
      stars.setAttribute('aria-hidden', 'true');

      const value = document.createElement('strong');
      value.className = 'review-score-value';
      const number = Number(score);
      value.textContent = `${Number.isFinite(number) ? number.toLocaleString('fr-CH', { maximumFractionDigits: 1 }) : '—'}/5`;

      row.append(name, stars, value);
      scores.append(row);
    });

    const comment = document.createElement('p');
    comment.textContent = review.commentaire;

    const person = document.createElement('div');
    person.className = 'review-person';
    person.textContent = review.prenom;

    const sector = document.createElement('small');
    sector.className = 'review-sector';
    sector.textContent = review.secteur_activite;

    const date = document.createElement('small');
    date.className = 'review-sector';
    const dateOnly = String(review.date_publication || '').slice(0, 10);
    date.textContent = new Intl.DateTimeFormat('fr-CH', { dateStyle: 'long' }).format(
      new Date(`${dateOnly}T12:00:00Z`),
    );

    card.append(scores, comment, person, sector, date);
    return card;
  }

  async function loadReviews() {
    try {
      const response = await fetch('/api/reviews', { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('avis_indisponibles');
      const result = await response.json();
      average.textContent = Number(result.average).toFixed(1).replace('.', ',');
      count.textContent = `Note générale sur ${result.count} avis`;
      track.replaceChildren(...result.reviews.map(renderReview));
      loadStatus.textContent = result.count ? '' : 'Les avis validés apparaîtront ici.';
    } catch {
      average.textContent = '—';
      count.textContent = 'Avis temporairement indisponibles';
      loadStatus.textContent = 'Impossible de charger les avis pour le moment.';
    }
  }

  document.querySelectorAll('[data-review-direction]').forEach((button) => {
    button.addEventListener('click', () => {
      const direction = Number(button.dataset.reviewDirection) || 1;
      track.scrollBy({ left: direction * track.clientWidth * 0.85, behavior: 'smooth' });
    });
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const status = document.getElementById('review-request-status');
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    status.textContent = 'Vérification en cours…';
    try {
      const response = await fetch('/api/reviews/verification-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ email: form.elements.email.value }),
      });
      if (response.status === 503) {
        status.textContent = 'La vérification par e-mail n’est pas configurée. Aucun e-mail n’a été envoyé.';
        return;
      }
      status.textContent = response.ok
        ? 'Si cette adresse correspond à un participant, un lien de vérification a été envoyé.'
        : 'Impossible de lancer la vérification. Vérifiez l’adresse et réessayez.';
    } catch {
      status.textContent = 'Service temporairement indisponible. Réessayez plus tard.';
    } finally {
      button.disabled = false;
    }
  });

  reviewForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const status = document.getElementById('review-form-status');
    const button = reviewForm.querySelector('button[type="submit"]');
    const fields = new FormData(reviewForm);
    button.disabled = true;
    status.textContent = 'Envoi de votre avis…';
    try {
      const response = await fetch('/api/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          prenom: fields.get('prenom'),
          secteur_activite: fields.get('secteur_activite'),
          note_interet: Number(fields.get('note_interet')),
          note_accessibilite: Number(fields.get('note_accessibilite')),
          note_plaisir: Number(fields.get('note_plaisir')),
          commentaire: fields.get('commentaire'),
          consent: reviewForm.elements.consent.checked,
        }),
      });
      if (response.status === 201) {
        status.textContent = 'Merci, votre avis vérifié est publié.';
        reviewForm.reset();
        reviewForm.hidden = true;
        form.hidden = true;
        await loadReviews();
      } else if (response.status === 409) {
        status.textContent = 'Un avis a déjà été déposé avec cette adresse.';
      } else {
        status.textContent = 'Impossible de publier l’avis. Vérifiez les champs et réessayez.';
      }
    } catch {
      status.textContent = 'Service temporairement indisponible. Réessayez plus tard.';
    } finally {
      button.disabled = false;
    }
  });

  async function verifyLinkToken() {
    const token = new URLSearchParams(location.hash.slice(1)).get('review-token');
    if (!token) return;
    const status = document.getElementById('review-request-status');
    status.textContent = 'Vérification du lien…';
    try {
      const response = await fetch('/api/reviews/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (!response.ok) throw new Error('lien_invalide');
      form.hidden = true;
      reviewForm.hidden = false;
      status.textContent = 'Adresse vérifiée. Vous pouvez déposer votre avis.';
    } catch {
      status.textContent = 'Ce lien est invalide, expiré ou déjà utilisé.';
    } finally {
      history.replaceState(null, '', location.pathname + location.search);
    }
  }

  loadReviews();
  verifyLinkToken();
})();
