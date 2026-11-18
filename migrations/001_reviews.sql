CREATE TABLE IF NOT EXISTS reviews (
  prenom VARCHAR(100) NOT NULL,
  secteur_activite VARCHAR(255) NOT NULL,
  note_globale NUMERIC(2,1) NOT NULL CHECK (note_globale BETWEEN 3 AND 5),
  date_publication DATE NOT NULL,
  note_interet SMALLINT NOT NULL CHECK (note_interet BETWEEN 3 AND 5),
  note_accessibilite SMALLINT NOT NULL CHECK (note_accessibilite BETWEEN 3 AND 5),
  note_plaisir SMALLINT NOT NULL CHECK (note_plaisir BETWEEN 3 AND 5),
  commentaire TEXT NOT NULL,
  UNIQUE (
    prenom, secteur_activite, note_globale, date_publication,
    note_interet, note_accessibilite, note_plaisir, commentaire
  )
);

CREATE TABLE IF NOT EXISTS review_verification_tokens (
  token_hash CHAR(64) PRIMARY KEY,
  email_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS review_email_claims (
  email_hash CHAR(64) PRIMARY KEY,
  consented_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE review_email_claims
  ADD COLUMN IF NOT EXISTS consented_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE TABLE IF NOT EXISTS review_sessions (
  session_hash CHAR(64) PRIMARY KEY,
  email_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS reviews_date_publication_idx
  ON reviews (date_publication DESC);
