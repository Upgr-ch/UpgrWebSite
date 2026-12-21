(() => {
  const form = document.getElementById('access-choice-form');
  const offerName = document.getElementById('offer-name');
  const previewNote = document.getElementById('preview-note');
  const consentWrap = document.getElementById('immediate-consent');
  const consentCheckbox = document.getElementById('immediate-consent-checkbox');
  const countrySelect = document.getElementById('residence-country');
  const accessChoiceOptions = document.getElementById('access-choice-options');
  const swissAccessNote = document.getElementById('swiss-access-note');
  const otherAccessNote = document.getElementById('other-access-note');
  const accessRadios = [...form.querySelectorAll('input[name="accessChoice"]')];
  const continueButton = document.getElementById('continue-button');
  const status = document.getElementById('form-status');
  const returnLink = document.getElementById('return-to-offer');
  const query = new URLSearchParams(window.location.search);
  const offerKey = query.get('offre') || '';
  const returnPath = query.get('retour') || '';

  if (returnPath.startsWith('/') && !returnPath.startsWith('//') && !returnPath.startsWith('/choix-acces')) {
    returnLink.href = returnPath;
  }

  function showStatus(message, state = '') {
    status.textContent = message;
    status.dataset.state = state;
  }

  function updateResidenceFlow() {
    const country = countrySelect.value;
    const isSwissResident = country === 'CH';
    const selectedOption = countrySelect.selectedOptions[0];
    const isEUResident = selectedOption?.dataset.eu === 'true';
    const showChoice = Boolean(country) && isEUResident;

    accessChoiceOptions.hidden = !showChoice;
    accessRadios.forEach((radio) => {
      radio.disabled = !showChoice;
      if (!showChoice) radio.checked = false;
    });
    swissAccessNote.hidden = !isSwissResident;
    otherAccessNote.hidden = !country || isSwissResident || isEUResident;
    consentWrap.hidden = true;
    consentCheckbox.required = false;
    consentCheckbox.checked = false;
  }

  async function initialize() {
    try {
      const response = await fetch('/api/checkout/choices/config', { cache: 'no-store' });
      const config = await response.json();
      if (!response.ok || !config.enabled) {
        form.hidden = true;
        showStatus('Ce parcours de test n’est pas activé.');
        return;
      }
      const offer = config.offers && config.offers[offerKey];
      if (!offer) {
        form.hidden = true;
        showStatus('Cette offre n’est pas reconnue. Retournez à la page précédente.');
        return;
      }
      offerName.textContent = offer.label;
      previewNote.hidden = !config.previewOnly;
      form.dataset.previewOnly = String(Boolean(config.previewOnly));
    } catch {
      form.hidden = true;
      showStatus('Le parcours est momentanément indisponible. Aucun paiement n’a été lancé.');
    }
  }

  form.addEventListener('change', (event) => {
    if (event.target.name === 'residenceCountry') {
      updateResidenceFlow();
      return;
    }
    if (event.target.name !== 'accessChoice') return;
    const immediate = event.target.value === 'immediate';
    consentWrap.hidden = !immediate;
    consentCheckbox.required = immediate;
    if (!immediate) consentCheckbox.checked = false;
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    continueButton.disabled = true;
    showStatus('Enregistrement de votre choix…');

    const formData = new FormData(form);
    const residenceCountry = formData.get('residenceCountry');
    const isEUResident = countrySelect.selectedOptions[0]?.dataset.eu === 'true';
    try {
      const response = await fetch('/api/checkout/choices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          offerKey,
          residenceCountry,
          accessChoice: isEUResident ? formData.get('accessChoice') : 'immediate',
          acknowledged: isEUResident && consentCheckbox.checked,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        throw new Error(result.error || 'enregistrement_impossible');
      }
      if (!result.previewOnly && result.checkoutUrl) {
        window.location.assign(result.checkoutUrl);
        return;
      }
      form.hidden = true;
      showStatus('Votre choix a été enregistré dans l’aperçu. Aucun paiement n’a été lancé.', 'success');
    } catch {
      continueButton.disabled = false;
      showStatus('Impossible d’enregistrer ce choix. Réessayez ; aucun paiement n’a été lancé.', 'error');
    }
  });

  updateResidenceFlow();
  initialize();
})();
