-- Answer cache (customer review 2026-12-01): the same conversation asked of
-- the same model again within a day is answered from here, without a model
-- call and without counting against the person's quota. Until now the only
-- cache lived in one server instance's memory for 30 minutes; with many
-- short-lived instances it rarely hit.
--
-- A row belongs to one workspace (its key hashes the workspace id with the
-- model and the full conversation), so nobody is ever served another
-- workspace's answer. Rows without a workspace hold answers to prompts
-- Osirus itself wrote (the sample questions), identical for everyone and
-- free of personal data. Rows live for a day; the scheduler's retention
-- step deletes expired ones, and a workspace's rows go with it.
CREATE TABLE IF NOT EXISTS osirus.answer_cache (
  key text NOT NULL,
  workspace_id uuid,
  model_ref text NOT NULL,
  model_name text,
  answer text NOT NULL,
  reasoning text NOT NULL DEFAULT '',
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone NOT NULL,
  hits integer NOT NULL DEFAULT 0,
  CONSTRAINT answer_cache_pkey PRIMARY KEY (key),
  CONSTRAINT answer_cache_key_check CHECK (key ~ '^[0-9a-f]{64}$'),
  CONSTRAINT answer_cache_answer_check
    CHECK (length(answer) BETWEEN 1 AND 200000),
  CONSTRAINT answer_cache_workspace_id_fkey
    FOREIGN KEY (workspace_id) REFERENCES osirus.workspaces (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS answer_cache_expires_at
  ON osirus.answer_cache (expires_at);
CREATE INDEX IF NOT EXISTS answer_cache_workspace_id
  ON osirus.answer_cache (workspace_id);

ALTER TABLE osirus.answer_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.answer_cache FORCE ROW LEVEL SECURITY;

CREATE POLICY answer_cache_read ON osirus.answer_cache
  AS PERMISSIVE FOR SELECT TO public
  USING (workspace_id IS NULL OR osirus.can_access_workspace(workspace_id));
CREATE POLICY answer_cache_write ON osirus.answer_cache
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (workspace_id IS NULL OR osirus.can_access_workspace(workspace_id));
CREATE POLICY answer_cache_update ON osirus.answer_cache
  AS PERMISSIVE FOR UPDATE TO public
  USING (workspace_id IS NULL OR osirus.can_access_workspace(workspace_id))
  WITH CHECK (workspace_id IS NULL OR osirus.can_access_workspace(workspace_id));
CREATE POLICY answer_cache_delete ON osirus.answer_cache
  AS PERMISSIVE FOR DELETE TO public
  USING (osirus.is_system() OR osirus.can_access_workspace(workspace_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON osirus.answer_cache TO osirus_app;
