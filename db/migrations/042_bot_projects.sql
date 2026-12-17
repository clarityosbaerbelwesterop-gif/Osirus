-- Personal notes and project documents. A document can be handed to another
-- bot of the same person, never to another member of the workspace.
CREATE TABLE osirus.bot_notes (
  workspace_id uuid NOT NULL REFERENCES osirus.workspaces ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES osirus.users ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES osirus.agents ON DELETE CASCADE,
  note text NOT NULL CHECK (length(note) <= 4000),
  PRIMARY KEY (user_id, workspace_id, agent_id)
);
CREATE TABLE osirus.bot_documents (
  id uuid PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES osirus.workspaces ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES osirus.users ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES osirus.agents ON DELETE CASCADE,
  folder text NOT NULL CHECK (length(folder) BETWEEN 1 AND 64),
  goal text NOT NULL CHECK (length(goal) BETWEEN 1 AND 4000),
  source_id uuid REFERENCES osirus.bot_documents ON DELETE SET NULL,
  state text NOT NULL CHECK (state IN ('working','review','done','failed','unchecked')),
  result text,
  review text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX bot_documents_recent ON osirus.bot_documents (user_id, workspace_id, created_at DESC);
CREATE UNIQUE INDEX bot_documents_busy ON osirus.bot_documents(user_id,workspace_id) WHERE state IN ('working','review');
ALTER TABLE osirus.bot_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.bot_notes FORCE ROW LEVEL SECURITY;
CREATE POLICY bot_notes_private ON osirus.bot_notes
  USING (user_id=osirus.current_user_id() AND osirus.can_access_workspace(workspace_id))
  WITH CHECK (user_id=osirus.current_user_id() AND osirus.can_access_workspace(workspace_id)
    AND EXISTS (SELECT 1 FROM osirus.agents a WHERE a.id=agent_id AND a.workspace_id=bot_notes.workspace_id));
ALTER TABLE osirus.bot_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.bot_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY bot_documents_private ON osirus.bot_documents
  USING (user_id=osirus.current_user_id() AND osirus.can_access_workspace(workspace_id))
  WITH CHECK (user_id=osirus.current_user_id() AND osirus.can_access_workspace(workspace_id)
    AND EXISTS (SELECT 1 FROM osirus.agents a WHERE a.id=agent_id AND a.workspace_id=bot_documents.workspace_id));
GRANT SELECT, INSERT, UPDATE, DELETE ON osirus.bot_notes, osirus.bot_documents TO osirus_app;
-- One optional restore point, lifecycle tied to the seven-day working folder.
ALTER TABLE osirus.bot_computer_files ADD COLUMN checkpoint bytea, ADD COLUMN checkpoint_at timestamptz;
