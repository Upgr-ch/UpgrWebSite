(() => {
  const offerByPaymentLink = {
    '00w4gzdzJd5398s8XYgw00j': 'ebook-idea',
    '6oUdR9fHR7KJ70kfmmgw00k': 'ebook-human',
    '28EbJ18fp3utckE7TUgw00l': 'ebook-bundle',
    '5kQfZh2V5e97ckEa22gw00m': 'pack-discovery',
    'dRm9ATcvFe970BWeiigw00n': 'pack-complete',
    'aFa9AT67h3ut1G00rsgw00o': 'pack-complete-3x',
  };

  fetch('/api/checkout/choices/config', { cache: 'no-store' })
    .then((response) => response.ok ? response.json() : null)
    .then((config) => {
      if (!config || !config.enabled) return;
      document.addEventListener('click', (event) => {
        const target = event.target instanceof Element ? event.target : event.target.parentElement;
        const link = target && target.closest('a[href]');
        if (!link) return;
        if (/openUpsell\s*\(/.test(link.getAttribute('onclick') || '')) return;
        let url;
        try {
          url = new URL(link.href);
        } catch {
          return;
        }
        if (url.hostname !== 'buy.stripe.com') return;
        const offerKey = offerByPaymentLink[url.pathname.replace(/^\/+/, '')];
        if (!offerKey) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const returnPath = `${window.location.pathname}${window.location.search}`;
        window.location.assign(
          `/choix-acces?offre=${encodeURIComponent(offerKey)}&retour=${encodeURIComponent(returnPath)}`
        );
      }, true);
    })
    .catch(() => {});
})();
