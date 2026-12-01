-- Bring your own key (customer review 2026-12-01): a person on a paid plan
-- may store their own API key for OpenRouter, OpenAI, Anthropic, xAI or
-- Google. Their answers then run on that key: the provider bills them
-- directly and nothing counts against their Osirus quota.
--
-- One key per person, workspace and provider. The key is sealed like every
-- other stored credential (AES-256-GCM, purpose "provider-key", the
-- workspace as authenticated data); only its last four characters are kept
-- readable, to tell keys apart. It goes with the person or the workspace.
CREATE TABLE IF NOT EXISTS osirus.provider_keys (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  provider text NOT NULL,
  key_sealed text NOT NULL,
  last4 text NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  verified_at timestamp with time zone,
  last_used_at timestamp with time zone,
  CONSTRAINT provider_keys_pkey PRIMARY KEY (id),
  CONSTRAINT provider_keys_unique UNIQUE (user_id, workspace_id, provider),
  CONSTRAINT provider_keys_provider_check CHECK (
    provider IN ('own-openrouter', 'own-openai', 'own-anthropic', 'own-xai', 'own-google')
  ),
  CONSTRAINT provider_keys_last4_check CHECK (length(last4) BETWEEN 1 AND 4),
  CONSTRAINT provider_keys_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES osirus.users (id) ON DELETE CASCADE,
  CONSTRAINT provider_keys_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES osirus.workspaces (id) ON DELETE CASCADE
);

ALTER TABLE osirus.provider_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.provider_keys FORCE ROW LEVEL SECURITY;

-- Only the key's own person, in a workspace they belong to. The system
-- (scheduler) reseals keys after a key rotation (connectors/reseal.ts).
CREATE POLICY provider_keys_read ON osirus.provider_keys
  AS PERMISSIVE FOR SELECT TO public
  USING (
    osirus.is_system()
    OR (user_id = osirus.current_user_id()
        AND osirus.can_access_workspace(workspace_id))
  );
CREATE POLICY provider_keys_write ON osirus.provider_keys
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (
    user_id = osirus.current_user_id()
    AND osirus.can_access_workspace(workspace_id)
  );
CREATE POLICY provider_keys_update ON osirus.provider_keys
  AS PERMISSIVE FOR UPDATE TO public
  USING (
    osirus.is_system()
    OR (user_id = osirus.current_user_id()
        AND osirus.can_access_workspace(workspace_id))
  )
  WITH CHECK (
    osirus.is_system()
    OR (user_id = osirus.current_user_id()
        AND osirus.can_access_workspace(workspace_id))
  );
CREATE POLICY provider_keys_delete ON osirus.provider_keys
  AS PERMISSIVE FOR DELETE TO public
  USING (
    user_id = osirus.current_user_id()
    AND osirus.can_access_workspace(workspace_id)
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON osirus.provider_keys TO osirus_app;
