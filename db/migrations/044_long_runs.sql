-- Long Code runs survive.
--
-- A Code task works for hours in slices of four minutes. Two things in the
-- database ended such runs early or let them run on uncounted:
--
--   1. A worker that vanished (a crashed or stopped function) counted like a
--      failure of the stage's own work. Most stages allow one attempt, so a
--      single lost lease ended the run, and nothing said why: production,
--      November and December 2026, three of four failed Code runs.
--      A stage may now name how many workers in a row it can lose
--      (retry_policy.maxLost, default 0: unchanged). A claim after such a
--      loss continues the stage; it is not one of its attempts. The limit on
--      the stage's own failures stays exactly as it was.
--   2. A run's time budget was stored and never charged: of 39 budgets not
--      one had counted a second. The time a slice worked is now part of the
--      slice's settlement, charged once per attempt like its calls.
--
-- A stage that ends at its slice limit records that on its last attempt, so
-- the person reads what happened instead of a bare "failed".

-- Which of its tries a stage is on, as the claim counted it. The statement
-- that claims reads the stage as it was before the claim, so a worker never
-- knew its try was the last one: it parked the failure for a later claim,
-- which then only closed the stage.
ALTER TABLE osirus.run_attempts
  ADD COLUMN IF NOT EXISTS stage_try integer;

-- Same function as 022, plus:
--   - lost workers up to maxLost in a row are no retry;
--   - the slice limit leaves its name on the last attempt;
--   - a stage closed at one of its limits does not end the claim. The search
--     goes on, so a run whose checks were left out there gets its next stage
--     from the same claim. The scheduler took the empty answer for "no work"
--     and stopped.
CREATE OR REPLACE FUNCTION osirus.claim_next_stage(
  p_worker_id text,
  p_lease_seconds integer DEFAULT 60,
  p_run_id uuid DEFAULT NULL
)
RETURNS osirus.run_attempts
LANGUAGE plpgsql
AS $function$
DECLARE
  v_stage osirus.run_stages;
  v_attempt osirus.run_attempts;
  v_max_attempts integer;
  v_max_slices integer;
  v_max_lost integer;
  v_attempt_number integer;
  v_try integer;
  v_last_id uuid;
  v_last_status text;
  v_lost_in_a_row integer;
  v_is_retry boolean;
BEGIN
  IF p_worker_id IS NULL OR length(p_worker_id) = 0 THEN
    RAISE EXCEPTION 'worker_id_required';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds <= 0 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'invalid_lease_seconds';
  END IF;

  -- Retire leases whose holder stopped heartbeating.
  UPDATE osirus.run_attempts a
     SET status = 'lost',
         completed_at = now(),
         failure_class = COALESCE(a.failure_class, 'lease_expired')
   WHERE a.status IN ('claimed', 'running')
     AND a.lease_expires_at IS NOT NULL
     AND a.lease_expires_at <= now()
     AND (p_run_id IS NULL OR a.run_id = p_run_id);

  -- A stage marked running with no live attempt behind it lost its worker.
  -- Send it back to blocked so it is claimable again.
  UPDATE osirus.run_stages s
     SET status = 'blocked'
   WHERE s.status = 'running'
     AND (p_run_id IS NULL OR s.run_id = p_run_id)
     AND NOT EXISTS (
       SELECT 1
         FROM osirus.run_attempts a
        WHERE a.stage_id = s.id
          AND a.status IN ('claimed', 'running')
     );

  -- Bounded: one claim closes at most this many stages on its way.
  FOR v_round IN 1..20 LOOP
    SELECT s.*
      INTO v_stage
      FROM osirus.run_stages s
      JOIN osirus.runs r ON r.id = s.run_id
     WHERE s.status IN ('pending', 'blocked')
       AND (p_run_id IS NULL OR s.run_id = p_run_id)
       AND (s.runnable_after IS NULL OR s.runnable_after <= now())
       AND r.cancel_requested = false
       AND r.status NOT IN ('completed', 'failed', 'cancelled', 'cancelling')
       AND r.paused_at IS NULL
       AND NOT EXISTS (
         SELECT 1
           FROM osirus.run_stage_dependencies d
           JOIN osirus.run_stages dep ON dep.id = d.depends_on_stage_id
          WHERE d.stage_id = s.id
            AND dep.status NOT IN ('completed', 'skipped')
       )
     ORDER BY r.priority DESC, s.runnable_after NULLS FIRST, s.run_id, s.ordinal
       FOR UPDATE OF s SKIP LOCKED
     LIMIT 1;

    IF NOT FOUND THEN
      RETURN NULL;
    END IF;

    v_max_attempts := GREATEST(COALESCE((v_stage.retry_policy ->> 'maxAttempts')::integer, 1), 1);
    v_max_slices := GREATEST(COALESCE((v_stage.retry_policy ->> 'maxSlices')::integer, 64), 1);
    v_max_lost := GREATEST(COALESCE((v_stage.retry_policy ->> 'maxLost')::integer, 0), 0);

    SELECT a.id, a.status
      INTO v_last_id, v_last_status
      FROM osirus.run_attempts a
     WHERE a.stage_id = v_stage.id
     ORDER BY a.attempt_number DESC
     LIMIT 1;

    -- Slices are bounded independently of retries. A worker that keeps returning
    -- PROGRESS is making progress by contract, but nothing here trusts that
    -- contract to terminate on its own.
    IF v_stage.slice_count >= v_max_slices THEN
      UPDATE osirus.run_attempts
         SET failure_class = COALESCE(failure_class, 'slice_limit')
       WHERE id = v_last_id;
      UPDATE osirus.run_stages
         SET status = CASE WHEN failure_policy = 'skip_stage' THEN 'skipped' ELSE 'failed' END,
             completed_at = now()
       WHERE id = v_stage.id;
      CONTINUE;
    END IF;

    -- Workers lost since the stage last settled a slice or failed on its own.
    SELECT count(*)
      INTO v_lost_in_a_row
      FROM osirus.run_attempts a
     WHERE a.stage_id = v_stage.id
       AND a.status = 'lost'
       AND a.attempt_number > COALESCE((
         SELECT max(b.attempt_number)
           FROM osirus.run_attempts b
          WHERE b.stage_id = v_stage.id
            AND b.status <> 'lost'
       ), 0);

    -- Only a claim that follows a failed, lost or cancelled attempt is a retry.
    -- A claim that continues a stage which yielded mid-flight is not, or a stage
    -- allowed a single attempt could never resume after its first slice. Nor is
    -- one that follows a worker the stage may lose: the work did not fail.
    v_is_retry := v_last_status IS NULL
               OR v_last_status IN ('failed', 'cancelled')
               OR (v_last_status = 'lost' AND v_lost_in_a_row > v_max_lost);

    -- Attempts are bounded here, not by the caller: a caller that forgets cannot
    -- produce an unbounded retry loop.
    IF v_is_retry AND v_stage.attempt_count >= v_max_attempts THEN
      UPDATE osirus.run_stages
         SET status = CASE WHEN failure_policy = 'skip_stage' THEN 'skipped' ELSE 'failed' END,
             completed_at = now()
       WHERE id = v_stage.id;
      CONTINUE;
    END IF;

    v_try := v_stage.attempt_count + CASE WHEN v_is_retry THEN 1 ELSE 0 END;

    -- Derive the attempt number from the attempts themselves, not from the
    -- denormalised counter. attempt_count is the retry ceiling; if the two ever
    -- disagree, trusting the counter produces a duplicate key against
    -- run_attempts_run_stage_attempt_key. Same MAX+1-under-lock shape as
    -- osirus.append_run_event.
    SELECT COALESCE(MAX(a.attempt_number), 0) + 1
      INTO v_attempt_number
      FROM osirus.run_attempts a
     WHERE a.stage_id = v_stage.id;

    INSERT INTO osirus.run_attempts (
      run_id, stage_id, attempt_number, worker_kind, status,
      lease_owner, lease_token, lease_expires_at, heartbeat_at, started_at,
      stage_try
    )
    VALUES (
      v_stage.run_id, v_stage.id, v_attempt_number,
      COALESCE(v_stage.worker_kind, 'inline'), 'claimed',
      p_worker_id, gen_random_uuid(),
      now() + make_interval(secs => p_lease_seconds), now(), now(),
      v_try
    )
    RETURNING * INTO v_attempt;

    UPDATE osirus.run_stages
       SET status = 'running',
           attempt_count = v_try,
           slice_count = v_stage.slice_count + 1,
           started_at = COALESCE(started_at, now())
     WHERE id = v_stage.id;

    RETURN v_attempt;
  END LOOP;

  RETURN NULL;
END;
$function$;

ALTER TABLE osirus.stage_budget_settlements
  ADD COLUMN IF NOT EXISTS wall_clock_ms bigint NOT NULL DEFAULT 0;

ALTER TABLE osirus.stage_budget_settlements
  DROP CONSTRAINT IF EXISTS stage_budget_settlements_wall_clock_check;

ALTER TABLE osirus.stage_budget_settlements
  ADD CONSTRAINT stage_budget_settlements_wall_clock_check CHECK (wall_clock_ms >= 0);

-- CREATE OR REPLACE cannot change the argument list. The new argument has a
-- default, so the version of the app that is live while this deploys keeps
-- working with the eight it knows.
DROP FUNCTION IF EXISTS osirus.checkpoint_stage_budget(
  uuid, uuid, uuid, text, jsonb, integer, integer, integer
);

CREATE OR REPLACE FUNCTION osirus.checkpoint_stage_budget(
  p_run_id uuid,
  p_stage_id uuid,
  p_attempt_id uuid,
  p_label text,
  p_state jsonb,
  p_model_calls integer,
  p_tool_calls integer,
  p_attempts integer DEFAULT 0,
  p_wall_clock_ms bigint DEFAULT 0
)
RETURNS TABLE (
  version integer,
  exhausted boolean,
  reason text,
  charged_model_calls integer,
  charged_tool_calls integer,
  charged_attempts integer,
  charged_wall_clock_ms bigint
)
LANGUAGE plpgsql
AS $function$
DECLARE
  v_model integer;
  v_tool integer;
  v_attempts integer;
  v_wall_clock bigint;
  v_state jsonb;
  v_checkpoint osirus.checkpoints;
  v_exhausted boolean := false;
  v_reason text := NULL;
  v_version integer;
BEGIN
  -- Same lock save_run_checkpoint takes, so two settlers of one run cannot
  -- interleave a charge and a checkpoint.
  PERFORM pg_advisory_xact_lock(
    hashtextextended(p_run_id::text || ':checkpoint', 0)
  );

  IF NOT EXISTS (
    SELECT 1
      FROM osirus.run_attempts
     WHERE id = p_attempt_id
       AND run_id = p_run_id
       AND stage_id IS NOT DISTINCT FROM p_stage_id
  ) THEN
    RAISE EXCEPTION 'attempt_run_mismatch';
  END IF;

  -- This attempt already committed its checkpoint and its charge.
  IF EXISTS (
    SELECT 1
      FROM osirus.stage_budget_settlements
     WHERE attempt_id = p_attempt_id
  ) THEN
    SELECT c.version
      INTO v_version
      FROM osirus.checkpoints c
     WHERE c.run_id = p_run_id
     ORDER BY c.version DESC
     LIMIT 1;
    RETURN QUERY
      SELECT COALESCE(v_version, 0), false, NULL::text, 0, 0, 0, 0::bigint;
    RETURN;
  END IF;

  v_model := GREATEST(COALESCE(p_model_calls, 0), 0);
  v_tool := GREATEST(COALESCE(p_tool_calls, 0), 0);
  v_attempts := GREATEST(COALESCE(p_attempts, 0), 0);
  v_wall_clock := GREATEST(COALESCE(p_wall_clock_ms, 0), 0);

  INSERT INTO osirus.stage_budget_settlements (
    attempt_id, run_id, stage_id, model_calls, tool_calls, attempts,
    wall_clock_ms
  )
  VALUES (
    p_attempt_id, p_run_id, p_stage_id, v_model, v_tool, v_attempts,
    v_wall_clock
  );

  v_state := CASE
    WHEN jsonb_typeof(p_state) = 'object' THEN p_state
    ELSE '{}'::jsonb
  END;
  -- pendingBudget is the instruction to charge, not run state. The resume
  -- computes a fresh delta from the loop counts stored beside it.
  v_state := (v_state - 'pendingBudget') || jsonb_build_object(
    'budgetSettlement',
    jsonb_build_object(
      'attemptId', p_attempt_id,
      'modelCalls', v_model,
      'toolCalls', v_tool,
      'attempts', v_attempts,
      'wallClockMs', v_wall_clock
    )
  );

  v_checkpoint := osirus.save_run_checkpoint(
    p_run_id, p_stage_id, p_label, v_state
  );

  -- A resume reads the newest checkpoint only, and each one carries the whole
  -- state again: kept in full, a run of a hundred slices would hold a hundred
  -- copies. The last three keep theirs, older ones their label and time.
  UPDATE osirus.checkpoints c
     SET state = '{}'::jsonb
   WHERE c.run_id = p_run_id
     AND c.version <= v_checkpoint.version - 3
     AND c.state <> '{}'::jsonb;

  IF v_model > 0 OR v_tool > 0 OR v_attempts > 0 OR v_wall_clock > 0 THEN
    SELECT b.exhausted, b.reason
      INTO v_exhausted, v_reason
      FROM osirus.consume_budget(
        p_run_id,
        'run',
        NULL::uuid,
        0::bigint,
        0::bigint,
        v_model,
        v_tool,
        v_attempts,
        0,
        v_wall_clock,
        0::numeric
      ) AS b;
  END IF;

  RETURN QUERY
    SELECT v_checkpoint.version,
           COALESCE(v_exhausted, false),
           v_reason,
           v_model,
           v_tool,
           v_attempts,
           v_wall_clock;
END;
$function$;

-- A dropped function loses its grants, and Postgres gives EXECUTE on a new
-- one to everyone (020).
REVOKE ALL ON FUNCTION osirus.checkpoint_stage_budget(
  uuid, uuid, uuid, text, jsonb, integer, integer, integer, bigint
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.checkpoint_stage_budget(
  uuid, uuid, uuid, text, jsonb, integer, integer, integer, bigint
) TO osirus_app;
