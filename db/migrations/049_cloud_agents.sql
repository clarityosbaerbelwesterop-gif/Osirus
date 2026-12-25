-- Cloud agents: a goal a person (or one of their bots, with their approval)
-- hands over, worked on by a run in the cloud while nobody watches.
--
-- 1. cloud_agents: the agent. Its goal, where it works, its conversation and
--    the run it started last. How it is doing is read from that run and never
--    stored a second time. An agent is its starter's alone, as a routine is
--    (046): the policy says so, not only the queries.
-- 2. cloud_agent_files: what an agent leaves behind. Its computer is deleted
--    with the run, so its files are copied here first: to download, and to
--    begin the next run of the same conversation with. Deleted after 30 days
--    (lib/privacy/retention.ts).
-- 3. sessions.cloud_agent: the conversation belongs to a cloud agent. It is
--    listed in that tab, and Code does not open on it.
-- 4. The two reserve functions: how many agents of a person may work at once
--    is counted and the place taken in one step, behind a lock per person.
--    Counted by the application, two starts in the same moment would both
--    find the last place free.

CREATE TABLE IF NOT EXISTS osirus.cloud_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL
    REFERENCES osirus.organizations (id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL
    REFERENCES osirus.workspaces (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES osirus.users (id) ON DELETE CASCADE,
  -- Who gave the start: the person, or a bot the person allowed to.
  started_by text NOT NULL DEFAULT 'person',
  agent_id uuid REFERENCES osirus.agents (id) ON DELETE SET NULL,
  -- The bot's conversation the start came from; the outcome is told there.
  bot_session_id uuid REFERENCES osirus.sessions (id) ON DELETE SET NULL,
  -- "code" works in a repository, "task" on an empty computer of its own.
  kind text NOT NULL,
  title text NOT NULL,
  goal text NOT NULL,
  repository text,
  branch text,
  session_id uuid REFERENCES osirus.sessions (id) ON DELETE CASCADE,
  -- The run this agent started last.
  run_id uuid REFERENCES osirus.runs (id) ON DELETE SET NULL,
  -- One request, or one approved action of a bot, starts one agent.
  request_id uuid NOT NULL,
  -- A place is taken and the run is being created. Counts for a few minutes.
  starting_since timestamptz,
  -- The run whose end the person was told of.
  reported_run_id uuid,
  -- The run whose work was copied off its computer.
  kept_run_id uuid,
  -- The pull request it opened last; a follow-up continues on it.
  pull_request_url text,
  pull_request_branch text,
  -- Its last run was the free plan's demo.
  demo boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cloud_agents_started_by_check
    CHECK (started_by IN ('person', 'bot')),
  CONSTRAINT cloud_agents_bot_check
    CHECK (started_by = 'bot' OR (agent_id IS NULL AND bot_session_id IS NULL)),
  CONSTRAINT cloud_agents_kind_check CHECK (kind IN ('code', 'task')),
  CONSTRAINT cloud_agents_target_check
    CHECK (kind = 'task' OR (repository IS NOT NULL AND branch IS NOT NULL)),
  CONSTRAINT cloud_agents_title_check CHECK (length(title) BETWEEN 1 AND 200),
  CONSTRAINT cloud_agents_goal_check CHECK (length(goal) BETWEEN 1 AND 20000),
  CONSTRAINT cloud_agents_request_unique UNIQUE (user_id, request_id)
);

CREATE INDEX IF NOT EXISTS cloud_agents_list_idx
  ON osirus.cloud_agents (user_id, workspace_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS cloud_agents_session_idx
  ON osirus.cloud_agents (session_id)
  WHERE session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS cloud_agents_run_idx
  ON osirus.cloud_agents (run_id)
  WHERE run_id IS NOT NULL;
-- What the scheduler looks for: runs whose end nobody was told of yet.
CREATE INDEX IF NOT EXISTS cloud_agents_untold_idx
  ON osirus.cloud_agents (updated_at)
  WHERE run_id IS NOT NULL AND run_id IS DISTINCT FROM reported_run_id;
CREATE INDEX IF NOT EXISTS cloud_agents_bot_idx
  ON osirus.cloud_agents (agent_id)
  WHERE agent_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS osirus.cloud_agent_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL
    REFERENCES osirus.organizations (id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL
    REFERENCES osirus.workspaces (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES osirus.users (id) ON DELETE CASCADE,
  cloud_agent_id uuid NOT NULL
    REFERENCES osirus.cloud_agents (id) ON DELETE CASCADE,
  run_id uuid NOT NULL REFERENCES osirus.runs (id) ON DELETE CASCADE,
  -- "file" is a file as the agent left it; "changes" is one patch with
  -- everything the agent changed in a repository.
  role text NOT NULL,
  path text NOT NULL,
  media_type text NOT NULL,
  bytes integer NOT NULL,
  -- As text: it travels over the database's HTTP driver, which has no binary.
  content_base64 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cloud_agent_files_role_check CHECK (role IN ('file', 'changes')),
  CONSTRAINT cloud_agent_files_path_check
    CHECK (length(path) BETWEEN 1 AND 400),
  CONSTRAINT cloud_agent_files_bytes_check
    CHECK (bytes BETWEEN 0 AND 4000000),
  CONSTRAINT cloud_agent_files_unique UNIQUE (run_id, role, path)
);

CREATE INDEX IF NOT EXISTS cloud_agent_files_agent_idx
  ON osirus.cloud_agent_files (cloud_agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS cloud_agent_files_person_idx
  ON osirus.cloud_agent_files (user_id, created_at);

ALTER TABLE osirus.sessions
  ADD COLUMN IF NOT EXISTS cloud_agent boolean NOT NULL DEFAULT false;

ALTER TABLE osirus.cloud_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.cloud_agents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cloud_agents_private ON osirus.cloud_agents;
CREATE POLICY cloud_agents_private ON osirus.cloud_agents
  AS PERMISSIVE FOR ALL TO public
  USING (
    osirus.is_system()
    OR (
      user_id = osirus.current_user_id()
      AND osirus.can_access_workspace(workspace_id)
    )
  )
  WITH CHECK (
    osirus.is_system()
    OR (
      user_id = osirus.current_user_id()
      AND osirus.can_access_workspace(workspace_id)
      AND (
        agent_id IS NULL
        OR EXISTS (
          SELECT 1 FROM osirus.agents a
           WHERE a.id = agent_id AND a.workspace_id = cloud_agents.workspace_id
        )
      )
    )
  );

ALTER TABLE osirus.cloud_agent_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.cloud_agent_files FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cloud_agent_files_private ON osirus.cloud_agent_files;
CREATE POLICY cloud_agent_files_private ON osirus.cloud_agent_files
  AS PERMISSIVE FOR ALL TO public
  USING (
    osirus.is_system()
    OR (
      user_id = osirus.current_user_id()
      AND osirus.can_access_workspace(workspace_id)
    )
  )
  WITH CHECK (
    osirus.is_system()
    OR (
      user_id = osirus.current_user_id()
      AND osirus.can_access_workspace(workspace_id)
      AND EXISTS (
        SELECT 1 FROM osirus.cloud_agents c
         WHERE c.id = cloud_agent_id
           AND c.workspace_id = cloud_agent_files.workspace_id
           AND c.user_id = cloud_agent_files.user_id
      )
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE
  ON osirus.cloud_agents, osirus.cloud_agent_files TO osirus_app;

DROP TRIGGER IF EXISTS cloud_agents_touch_updated_at ON osirus.cloud_agents;
CREATE TRIGGER cloud_agents_touch_updated_at
  BEFORE UPDATE ON osirus.cloud_agents
  FOR EACH ROW EXECUTE FUNCTION osirus.touch_updated_at();

-- How many agents of this person are at work: a run that is not over, or a
-- start in progress. A start that never became a run stops counting after
-- five minutes; no start takes that long.
CREATE OR REPLACE FUNCTION osirus.cloud_agents_at_work(p_user_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, osirus
AS $$
  SELECT count(*)::integer
    FROM osirus.cloud_agents c
    LEFT JOIN osirus.runs r ON r.id = c.run_id
   WHERE c.user_id = p_user_id
     AND (
       c.starting_since > now() - interval '5 minutes'
       OR r.status NOT IN ('completed', 'failed', 'cancelled')
     );
$$;

-- Take a place for a new agent. "known": this request already made one.
-- "busy": as many as allowed are at work. "used": the demo of the last 24
-- hours is spent, free again at free_at. "reserved": the row is written and
-- the caller starts its run.
CREATE OR REPLACE FUNCTION osirus.reserve_cloud_agent(
  p_organization_id uuid,
  p_workspace_id uuid,
  p_user_id uuid,
  p_request_id uuid,
  p_kind text,
  p_title text,
  p_goal text,
  p_repository text,
  p_branch text,
  p_started_by text,
  p_agent_id uuid,
  p_bot_session_id uuid,
  p_at_once integer,
  p_demo boolean,
  p_demos_per_day integer
)
RETURNS TABLE (
  outcome text,
  cloud_agent_id uuid,
  at_work integer,
  free_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog, osirus
AS $$
DECLARE
  v_id uuid;
  v_busy integer;
  v_demos integer;
  v_oldest timestamptz;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('cloud_agents:' || p_user_id::text, 0)
  );

  SELECT c.id INTO v_id
    FROM osirus.cloud_agents c
   WHERE c.user_id = p_user_id AND c.request_id = p_request_id;
  IF v_id IS NOT NULL THEN
    RETURN QUERY SELECT 'known'::text, v_id, 0, NULL::timestamptz;
    RETURN;
  END IF;

  v_busy := osirus.cloud_agents_at_work(p_user_id);
  IF v_busy >= p_at_once THEN
    RETURN QUERY SELECT 'busy'::text, NULL::uuid, v_busy, NULL::timestamptz;
    RETURN;
  END IF;

  IF p_demo THEN
    SELECT count(*)::integer, min(c.created_at)
      INTO v_demos, v_oldest
      FROM osirus.cloud_agents c
     WHERE c.user_id = p_user_id
       AND c.demo
       AND c.created_at > now() - interval '24 hours';
    IF v_demos >= p_demos_per_day THEN
      RETURN QUERY SELECT 'used'::text, NULL::uuid, v_busy,
                          v_oldest + interval '24 hours';
      RETURN;
    END IF;
  END IF;

  INSERT INTO osirus.cloud_agents (
    organization_id, workspace_id, user_id, request_id, kind, title, goal,
    repository, branch, started_by, agent_id, bot_session_id, demo,
    starting_since
  ) VALUES (
    p_organization_id, p_workspace_id, p_user_id, p_request_id, p_kind,
    p_title, p_goal, p_repository, p_branch, p_started_by, p_agent_id,
    p_bot_session_id, p_demo, now()
  )
  RETURNING id INTO v_id;
  RETURN QUERY SELECT 'reserved'::text, v_id, v_busy + 1, NULL::timestamptz;
END;
$$;

-- Take a place for a further run of an agent that is done. "missing": not
-- this person's agent. "working": it has not finished yet.
CREATE OR REPLACE FUNCTION osirus.reserve_cloud_agent_run(
  p_cloud_agent_id uuid,
  p_user_id uuid,
  p_at_once integer
)
RETURNS TABLE (outcome text, at_work integer)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog, osirus
AS $$
DECLARE
  v_agent osirus.cloud_agents%ROWTYPE;
  v_busy integer;
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('cloud_agents:' || p_user_id::text, 0)
  );

  SELECT * INTO v_agent
    FROM osirus.cloud_agents c
   WHERE c.id = p_cloud_agent_id AND c.user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'missing'::text, 0;
    RETURN;
  END IF;

  IF v_agent.starting_since > now() - interval '5 minutes'
     OR EXISTS (
       SELECT 1 FROM osirus.runs r
        WHERE r.session_id = v_agent.session_id
          AND r.status NOT IN ('completed', 'failed', 'cancelled')
     )
  THEN
    RETURN QUERY SELECT 'working'::text, 0;
    RETURN;
  END IF;

  v_busy := osirus.cloud_agents_at_work(p_user_id);
  IF v_busy >= p_at_once THEN
    RETURN QUERY SELECT 'busy'::text, v_busy;
    RETURN;
  END IF;

  UPDATE osirus.cloud_agents
     SET starting_since = now()
   WHERE id = p_cloud_agent_id;
  RETURN QUERY SELECT 'reserved'::text, v_busy + 1;
END;
$$;

REVOKE ALL ON FUNCTION osirus.cloud_agents_at_work(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION osirus.reserve_cloud_agent(
  uuid, uuid, uuid, uuid, text, text, text, text, text, text, uuid, uuid,
  integer, boolean, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION osirus.reserve_cloud_agent_run(uuid, uuid, integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.cloud_agents_at_work(uuid) TO osirus_app;
GRANT EXECUTE ON FUNCTION osirus.reserve_cloud_agent(
  uuid, uuid, uuid, uuid, text, text, text, text, text, text, uuid, uuid,
  integer, boolean, integer) TO osirus_app;
GRANT EXECUTE ON FUNCTION osirus.reserve_cloud_agent_run(uuid, uuid, integer)
  TO osirus_app;
