-- The model share of every paid invoice, passed on to the model providers
-- (owner's decision 2026-12-06: per plan, the margin stays, the rest funds a
-- provider). One row per Stripe invoice, written by the webhook: what was
-- paid, the share that belongs to the models (MODEL_SHARE_OF_NET of the net
-- after Stripe's fee) and whether it was moved -- automatically, as a Stripe
-- balance transfer into the Issuing balance whose card pays OpenRouter, or
-- left "owed" for the owner to move by hand.
CREATE TABLE IF NOT EXISTS osirus.provider_funding (
  stripe_invoice_id text PRIMARY KEY,
  user_id uuid REFERENCES osirus.users(id) ON DELETE SET NULL,
  plan text,
  amount_paid_cents integer NOT NULL CHECK (amount_paid_cents >= 0),
  currency text NOT NULL,
  model_share_cents integer NOT NULL CHECK (model_share_cents >= 0),
  status text NOT NULL
    CHECK (status = ANY (ARRAY['owed', 'transferred', 'failed']::text[])),
  transfer_id text,
  error text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS provider_funding_created_idx
  ON osirus.provider_funding (created_at DESC);

ALTER TABLE osirus.provider_funding ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.provider_funding FORCE ROW LEVEL SECURITY;
-- Money between Osirus and its providers: the system caller only (the
-- webhook, the owner overview). No person reads or writes it directly.
CREATE POLICY provider_funding_system ON osirus.provider_funding
  AS PERMISSIVE FOR ALL TO public
  USING (osirus.is_system())
  WITH CHECK (osirus.is_system());

GRANT SELECT, INSERT, UPDATE ON osirus.provider_funding TO osirus_app;
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON osirus.provider_funding FROM osirus_app;
