-- The owner learns in the inbox (and by e-mail) when the OpenRouter credit
-- that pays the paid models runs low or is used up (owner's decision
-- 2026-12-02: customers' payments fund the providers' credit).
ALTER TABLE osirus.notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
ALTER TABLE osirus.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind = ANY (ARRAY[
    'approval_needed'::text, 'automation_completed'::text,
    'automation_failed'::text, 'run_blocked'::text,
    'connector_expired'::text, 'cancellation_received'::text,
    'provider_credit_low'::text
  ]));

-- Owner sign-ins (OSIRUS_OWNER_EMAILS) with a verified address. The app role
-- cannot read neon_auth (see 029), so the owner check behind the quota guard
-- (gateway/owners.ts) failed closed and never recognised an owner, and the
-- credit warning had nobody to tell. This function, owned by the migration
-- role, answers exactly this question, for the system caller only (the
-- scheduler, the quota guard), never inside a person's request.
CREATE OR REPLACE FUNCTION osirus.verified_owner_ids(emails text[])
RETURNS TABLE (user_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT osirus.is_system() THEN
    RAISE EXCEPTION 'system caller only';
  END IF;
  RETURN QUERY
    SELECT a.id
      FROM neon_auth."user" a
     WHERE a."emailVerified" IS TRUE
       AND lower(a.email) = ANY (emails);
END;
$$;

REVOKE ALL ON FUNCTION osirus.verified_owner_ids(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.verified_owner_ids(text[]) TO osirus_app;
