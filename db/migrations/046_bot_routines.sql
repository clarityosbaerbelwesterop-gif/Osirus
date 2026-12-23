-- Routines: a bot works at set times and writes to its person first.
--
-- 1. automations.agent_id: the automation is a routine of this bot and runs
--    in its chat, not as a task. It ends with the bot. Null, as for every
--    row until now, is an ordinary automation.
-- 2. run_slot, run_attempts, run_lease_until: which planned time is being
--    worked on, how often it was tried, and until when one worker holds it.
--    One planned time gives one message, however often it is started.
-- 3. A routine reads with its person's connections and writes into their
--    chat, so it is that person's alone. The policies enforce it.
-- 4. Two notifications: a bot wrote, a routine was left out.

ALTER TABLE osirus.automations
  ADD COLUMN IF NOT EXISTS agent_id uuid
    REFERENCES osirus.agents(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS run_slot timestamptz,
  ADD COLUMN IF NOT EXISTS run_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS run_lease_until timestamptz;

CREATE INDEX IF NOT EXISTS automations_agent_idx
  ON osirus.automations (agent_id)
  WHERE agent_id IS NOT NULL;

DROP POLICY IF EXISTS automations_read ON osirus.automations;
CREATE POLICY automations_read ON osirus.automations
  AS PERMISSIVE FOR SELECT TO public
  USING (
    osirus.can_access_workspace(workspace_id)
    AND (
      agent_id IS NULL
      OR created_by = osirus.current_user_id()
      OR osirus.is_system()
    )
  );

DROP POLICY IF EXISTS automations_write ON osirus.automations;
CREATE POLICY automations_write ON osirus.automations
  AS PERMISSIVE FOR ALL TO public
  USING (
    (agent_id IS NULL AND osirus.can_manage_workspace(workspace_id))
    OR (
      agent_id IS NOT NULL
      AND osirus.can_access_workspace(workspace_id)
      AND (created_by = osirus.current_user_id() OR osirus.is_system())
    )
  )
  WITH CHECK (
    (agent_id IS NULL AND osirus.can_manage_workspace(workspace_id))
    OR (
      agent_id IS NOT NULL
      AND osirus.can_access_workspace(workspace_id)
      AND (created_by = osirus.current_user_id() OR osirus.is_system())
      AND EXISTS (
        SELECT 1 FROM osirus.agents a
         WHERE a.id = agent_id AND a.workspace_id = automations.workspace_id
      )
    )
  );

ALTER TABLE osirus.notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
ALTER TABLE osirus.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind = ANY (ARRAY[
    'approval_needed'::text, 'automation_completed'::text,
    'automation_failed'::text, 'run_blocked'::text,
    'connector_expired'::text, 'cancellation_received'::text,
    'provider_credit_low'::text,
    'bot_message'::text, 'routine_skipped'::text
  ]));
