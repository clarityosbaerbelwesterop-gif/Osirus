-- Personal access tokens for Osirus as an MCP server (customer review
-- 2026-12-01): Claude Code, Cursor and other MCP clients reach a person's
-- Osirus (Agents, bots, approvals, quota) with a token made in Settings.
--
-- Only the SHA-256 of a token is stored; the token itself is shown once.
-- A token acts as its person in one workspace, never more: it is checked
-- on every request, and revoking or deleting the person or the workspace
-- ends it.
CREATE TABLE IF NOT EXISTS osirus.access_tokens (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  name text NOT NULL,
  token_hash text NOT NULL,
  prefix text NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  last_used_at timestamp with time zone,
  expires_at timestamp with time zone,
  revoked_at timestamp with time zone,
  CONSTRAINT access_tokens_pkey PRIMARY KEY (id),
  CONSTRAINT access_tokens_token_hash_key UNIQUE (token_hash),
  CONSTRAINT access_tokens_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT access_tokens_name_check CHECK (length(name) BETWEEN 1 AND 80),
  CONSTRAINT access_tokens_prefix_check CHECK (length(prefix) BETWEEN 4 AND 16),
  CONSTRAINT access_tokens_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES osirus.users (id) ON DELETE CASCADE,
  CONSTRAINT access_tokens_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES osirus.workspaces (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS access_tokens_user_id
  ON osirus.access_tokens (user_id);

ALTER TABLE osirus.access_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.access_tokens FORCE ROW LEVEL SECURITY;

-- A person sees and manages their own tokens in a workspace they belong
-- to; the MCP endpoint looks a token up by its hash as the system, before
-- it knows whose it is.
CREATE POLICY access_tokens_read ON osirus.access_tokens
  AS PERMISSIVE FOR SELECT TO public
  USING (
    osirus.is_system()
    OR (user_id = osirus.current_user_id()
        AND osirus.can_access_workspace(workspace_id))
  );
CREATE POLICY access_tokens_write ON osirus.access_tokens
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (
    user_id = osirus.current_user_id()
    AND osirus.can_access_workspace(workspace_id)
  );
CREATE POLICY access_tokens_update ON osirus.access_tokens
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
CREATE POLICY access_tokens_delete ON osirus.access_tokens
  AS PERMISSIVE FOR DELETE TO public
  USING (
    osirus.is_system()
    OR (user_id = osirus.current_user_id()
        AND osirus.can_access_workspace(workspace_id))
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON osirus.access_tokens TO osirus_app;
