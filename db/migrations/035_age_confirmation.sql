-- Age verification (owner's request 2026-11-30): Osirus is for people of 18
-- and over. Everyone confirms it once with a date of birth; only the
-- confirmation is stored, as document "age" next to the AGB, EULA and
-- privacy acceptances. The date of birth itself is never stored.

ALTER TABLE osirus.legal_acceptances
  DROP CONSTRAINT IF EXISTS legal_acceptances_document_check;

ALTER TABLE osirus.legal_acceptances
  ADD CONSTRAINT legal_acceptances_document_check CHECK (
    document = ANY (ARRAY['terms'::text, 'eula'::text, 'privacy'::text, 'age'::text])
  );
