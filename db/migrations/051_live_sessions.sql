-- Osirus Live: one session is a goal and the cloud computer that works on it
-- while the person watches.
--
-- 1. The row is what decides, not a process: every word of the person (a
--    correction, an approval, taking the controls) raises "revision", and a
--    step only counts while the revision it was planned for still stands.
-- 2. "pending" is what waits for the person: exactly one action with what
--    was shown about it, a question, or a handover. "approved" is that same
--    action once allowed; it is taken out before it is carried out, so it is
--    carried out at most once.
-- 3. A session belongs to the person who started it. Nobody else in the
--    workspace reads or steers it.
-- 4. Pictures of the computer and what the person types are never stored.
--    Ended sessions are deleted after 30 days (src/lib/privacy/retention.ts).

CREATE TABLE IF NOT EXISTS osirus.live_sessions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  goal text NOT NULL,
  plan text NOT NULL,
  demo boolean NOT NULL DEFAULT false,
  width integer NOT NULL,
  height integer NOT NULL,
  max_steps integer NOT NULL,
  max_minutes integer NOT NULL,
  max_cost_usd numeric(10, 6) NOT NULL,
  steps integer NOT NULL DEFAULT 0,
  cost_usd numeric(10, 6) NOT NULL DEFAULT 0,
  control text NOT NULL DEFAULT 'osirus',
  personal boolean NOT NULL DEFAULT false,
  revision integer NOT NULL DEFAULT 1,
  lease uuid,
  machine text NOT NULL DEFAULT 'none',
  machine_at timestamp with time zone,
  machine_until timestamp with time zone,
  pending jsonb,
  approved jsonb,
  log jsonb NOT NULL DEFAULT '[]'::jsonb,
  result text,
  result_url text,
  started_at timestamp with time zone,
  ends_at timestamp with time zone,
  ended_at timestamp with time zone,
  end_reason text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT live_sessions_pkey PRIMARY KEY (id),
  CONSTRAINT live_sessions_organization_fkey
    FOREIGN KEY (organization_id) REFERENCES osirus.organizations (id) ON DELETE CASCADE,
  CONSTRAINT live_sessions_workspace_fkey
    FOREIGN KEY (workspace_id) REFERENCES osirus.workspaces (id) ON DELETE CASCADE,
  CONSTRAINT live_sessions_user_fkey
    FOREIGN KEY (user_id) REFERENCES osirus.users (id) ON DELETE CASCADE,
  CONSTRAINT live_sessions_goal_check CHECK (length(goal) BETWEEN 1 AND 2000),
  CONSTRAINT live_sessions_control_check CHECK (control IN ('osirus', 'person')),
  CONSTRAINT live_sessions_machine_check CHECK (machine IN ('none', 'starting', 'ready')),
  CONSTRAINT live_sessions_end_check CHECK (
    (ended_at IS NULL AND end_reason IS NULL)
    OR (ended_at IS NOT NULL AND end_reason IN (
      'stopped', 'steps', 'time', 'cost', 'quota', 'idle', 'gone', 'failed'))
  )
);

-- One computer at a time for each person.
CREATE UNIQUE INDEX IF NOT EXISTS live_sessions_one_open
  ON osirus.live_sessions (user_id)
  WHERE ended_at IS NULL;

-- The demo looks at the last day of one person.
CREATE INDEX IF NOT EXISTS live_sessions_user_created
  ON osirus.live_sessions (user_id, created_at DESC);

ALTER TABLE osirus.live_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.live_sessions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS live_sessions_own ON osirus.live_sessions;
CREATE POLICY live_sessions_own ON osirus.live_sessions
  AS PERMISSIVE FOR ALL TO public
  USING (
    osirus.can_access_workspace(workspace_id)
    AND (user_id = osirus.current_user_id() OR osirus.is_system())
  )
  WITH CHECK (
    osirus.can_access_workspace(workspace_id)
    AND (user_id = osirus.current_user_id() OR osirus.is_system())
  );

DROP TRIGGER IF EXISTS live_sessions_touch_updated_at ON osirus.live_sessions;
CREATE TRIGGER live_sessions_touch_updated_at
  BEFORE UPDATE ON osirus.live_sessions
  FOR EACH ROW EXECUTE FUNCTION osirus.touch_updated_at();

GRANT SELECT, INSERT, UPDATE, DELETE ON osirus.live_sessions TO osirus_app;
