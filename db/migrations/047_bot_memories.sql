-- What a bot remembers about its person.
--
-- 1. bot_memories: short facts the bot took from the person's own messages.
--    They belong to that person and that bot; nobody else in the workspace
--    sees them. The message they came from may go, the fact stays until the
--    person deletes it, the bot or the account.
-- 2. bot_memory_off: a row means the person switched remembering off for
--    this bot. Nothing new is taken from their messages then.

CREATE TABLE osirus.bot_memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES osirus.workspaces ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES osirus.users ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES osirus.agents ON DELETE CASCADE,
  fact text NOT NULL CHECK (length(fact) BETWEEN 1 AND 300),
  source_message_id uuid REFERENCES osirus.messages ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
-- One fact once, and the list of one bot in one read.
CREATE UNIQUE INDEX bot_memories_fact
  ON osirus.bot_memories (user_id, workspace_id, agent_id, lower(fact));
CREATE INDEX bot_memories_source
  ON osirus.bot_memories (source_message_id)
  WHERE source_message_id IS NOT NULL;

CREATE TABLE osirus.bot_memory_off (
  workspace_id uuid NOT NULL REFERENCES osirus.workspaces ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES osirus.users ON DELETE CASCADE,
  agent_id uuid NOT NULL REFERENCES osirus.agents ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, workspace_id, agent_id)
);

ALTER TABLE osirus.bot_memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.bot_memories FORCE ROW LEVEL SECURITY;
CREATE POLICY bot_memories_private ON osirus.bot_memories
  USING (
    user_id = osirus.current_user_id()
    AND osirus.can_access_workspace(workspace_id)
  )
  WITH CHECK (
    user_id = osirus.current_user_id()
    AND osirus.can_access_workspace(workspace_id)
    AND EXISTS (
      SELECT 1 FROM osirus.agents a
       WHERE a.id = agent_id AND a.workspace_id = bot_memories.workspace_id
    )
  );

ALTER TABLE osirus.bot_memory_off ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.bot_memory_off FORCE ROW LEVEL SECURITY;
CREATE POLICY bot_memory_off_private ON osirus.bot_memory_off
  USING (
    user_id = osirus.current_user_id()
    AND osirus.can_access_workspace(workspace_id)
  )
  WITH CHECK (
    user_id = osirus.current_user_id()
    AND osirus.can_access_workspace(workspace_id)
    AND EXISTS (
      SELECT 1 FROM osirus.agents a
       WHERE a.id = agent_id AND a.workspace_id = bot_memory_off.workspace_id
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE
  ON osirus.bot_memories, osirus.bot_memory_off TO osirus_app;
