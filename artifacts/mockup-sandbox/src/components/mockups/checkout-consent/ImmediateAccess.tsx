import { useState } from "react";
import "./_group.css";
import "./immediate-access.css";

export function ImmediateAccess() {
  const [checked, setChecked] = useState(false);
  const [notice, setNotice] = useState("");
  const [checkoutType, setCheckoutType] = useState("paiement en une fois");
  const [isOpen, setIsOpen] = useState(false);

  function openConsent(type: string) {
    setCheckoutType(type);
    setChecked(false);
    setNotice("");
    setIsOpen(true);
  }

  function continueToCheckout() {
    if (!checked) return;
    setNotice(
      `Aperçu uniquement : l’accord serait enregistré avant le ${checkoutType}. Aucun paiement réel n’est lancé.`,
    );
  }

  return (
    <main className="consent-preview">
      <section className="purchase-card" aria-label="Aperçu du Pack complet">
        <p className="purchase-tag">Pack complet · 2 masterclasses + 2 ebooks</p>
        <h1>Pack complet + 2 ebooks</h1>
        <p className="purchase-description">
          Les deux masterclasses, les exercices interactifs et les deux ebooks
          numériques.
        </p>
        <div className="purchase-price">405 CHF</div>
        <p className="purchase-eur">/ 435 € à titre indicatif</p>
        <div className="purchase-options" aria-label="Options de paiement">
          <button
            className="purchase-button purchase-button--solid"
            onClick={() => openConsent("paiement en une fois")}
            type="button"
          >
            Commander
          </button>
          <button
            className="purchase-button purchase-button--solid"
            onClick={() => openConsent("paiement en trois fois")}
            type="button"
          >
            Régler en 3 fois
          </button>
        </div>
      </section>

      {isOpen && (
        <>
          <div className="consent-backdrop" aria-hidden="true" />
          <section
            aria-labelledby="consent-title"
            aria-modal="true"
            className="consent-dialog"
            role="dialog"
          >
            <button
              className="consent-back-button"
              onClick={() => setIsOpen(false)}
              type="button"
            >
              ← Retour au tarif
            </button>
            <p className="consent-kicker">Avant le paiement</p>
            <h2 id="consent-title">Accès immédiat</h2>
            <p className="consent-description">
              Vos contenus seront accessibles dès la confirmation du paiement.
            </p>

            <label className="consent-check-row">
              <input
                checked={checked}
                onChange={(event) => {
                  setChecked(event.target.checked);
                  setNotice("");
                }}
                type="checkbox"
              />
              <span>
                Je demande l’accès immédiat et reconnais perdre mon droit de
                rétractation dès le début de l’accès.
              </span>
            </label>
            <p className="consent-legal-note">
              Pour les achats soumis au droit de rétractation de l’Union européenne.
            </p>

            <button
              className="continue-button"
              disabled={!checked}
              onClick={continueToCheckout}
              type="button"
            >
              Continuer vers le paiement
            </button>
            <p className="consent-cgv">
              En poursuivant, vous accédez aux{" "}
              <a href="https://www.upgr.ch/cgv" rel="noreferrer" target="_blank">
                conditions générales
              </a>
              .
            </p>
            {notice && (
              <p className="prototype-notice" role="status">
                {notice}
              </p>
            )}
            <p className="prototype-caption">
              Maquette interactive · aucun paiement n’est effectué
            </p>
          </section>
        </>
      )}
    </main>
  );
}
