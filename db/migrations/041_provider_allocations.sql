-- NULL preserves pre-split history. OpenRouter gets the exact remainder.
ALTER TABLE osirus.provider_funding
  ADD COLUMN IF NOT EXISTS unorouter_cents integer
  CHECK (unorouter_cents BETWEEN 0 AND model_share_cents);

-- Owner-confirmed EUR debits for provider purchases. The previous total
-- serializes competing entries, including two distinct receipt IDs.
CREATE TABLE IF NOT EXISTS osirus.provider_receipts (
  provider text NOT NULL CHECK (provider IN ('openrouter','unorouter')),
  receipt text NOT NULL CHECK (length(receipt) BETWEEN 1 AND 100),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  prior_cents bigint NOT NULL CHECK (prior_cents >= 0),
  recorded_by uuid REFERENCES osirus.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, receipt),
  UNIQUE (provider, prior_cents)
);
ALTER TABLE osirus.provider_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.provider_receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY provider_receipts_system ON osirus.provider_receipts
  USING (osirus.is_system()) WITH CHECK (osirus.is_system());
GRANT SELECT, INSERT ON osirus.provider_receipts TO osirus_app;
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON osirus.provider_receipts FROM osirus_app;
