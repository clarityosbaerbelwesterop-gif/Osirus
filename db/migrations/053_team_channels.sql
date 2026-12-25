-- Channels: a team talks in one place, and can ask the AI there.
--
-- 1. team_channel_clocks: one number per team. Every change to its channels
--    and messages raises the number and is stamped with it. The row is held
--    until the change is committed, so the numbers come in the order in
--    which changes become visible, and "everything after n" misses nothing.
--    An open page asks for that every few seconds; while nothing happened,
--    the answer is this one row, found by its key.
-- 2. team_channels: open to everyone in the team. The general one exists
--    from the first day and stays as it is.
-- 3. team_messages: what was written, answers in threads, and what the AI
--    answered. Written by the functions of this file only, which check who
--    may; a deleted message keeps its place and loses its text.
-- 4. team_channel_reads: up to where a person has read. Nobody sees it of
--    anyone else.
-- 5. team_answer_jobs: what the AI still has to answer. One answer per
--    question, one worker at a time, on the budget of whoever asked.
-- 6. The rest of the team hub: a mention in the inbox, a task made from a
--    message, and who is in the team or away.
-- 7. Search in the words of the messages.
--
-- Everything here takes its locks in one order, so that nobody waits in a
-- ring: people and the team, then the channels and tasks whose change raises
-- the clock, then the clock, then messages and the rest. Leaving a team and
-- deleting one go the same way.
--
-- The parts that several functions share (next_channel_rev and others) have
-- no rights of their own. Within the functions that check who asks they can
-- write; called by themselves they fail at the tables, like any statement.

-- 1. The clock ----------------------------------------------------------------

-- Comes and goes with its team through the triggers in 6c. No foreign key: a
-- row that one transaction raises twice is checked against the team again,
-- and would wait for whoever holds the team's row and waits for this one.
CREATE TABLE IF NOT EXISTS osirus.team_channel_clocks (
  team_id uuid NOT NULL,
  rev bigint NOT NULL DEFAULT 0,
  -- The number at which somebody last joined, left, went away or came back:
  -- a page that is behind it shows names that are out of date.
  people bigint NOT NULL DEFAULT 0,
  CONSTRAINT team_channel_clocks_pkey PRIMARY KEY (team_id)
);

-- The next number, and the team's turn until the transaction ends. Null when
-- the team has no clock: it is just being started, or just being deleted.
CREATE OR REPLACE FUNCTION osirus.next_channel_rev(
  p_team uuid,
  p_people boolean DEFAULT false
)
RETURNS bigint
LANGUAGE sql
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  UPDATE osirus.team_channel_clocks c
     SET rev = c.rev + 1,
         people = CASE WHEN p_people THEN c.rev + 1 ELSE c.people END
   WHERE c.team_id = p_team
  RETURNING c.rev;
$function$;

-- 2. Channels -----------------------------------------------------------------

CREATE TABLE IF NOT EXISTS osirus.team_channels (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  name text NOT NULL,
  -- What it is for, in a sentence.
  purpose text NOT NULL DEFAULT '',
  general boolean NOT NULL DEFAULT false,
  created_by uuid,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  -- Closed: stays readable, nothing new is written.
  archived_at timestamp with time zone,
  changed bigint NOT NULL DEFAULT 0,
  CONSTRAINT team_channels_pkey PRIMARY KEY (id),
  -- For the tables below: a row about a channel is always of its team.
  CONSTRAINT team_channels_team_key UNIQUE (team_id, id),
  CONSTRAINT team_channels_team_fkey FOREIGN KEY (team_id)
    REFERENCES osirus.teams (id) ON DELETE CASCADE,
  CONSTRAINT team_channels_created_by_fkey FOREIGN KEY (created_by)
    REFERENCES osirus.users (id) ON DELETE SET NULL,
  CONSTRAINT team_channels_name_check
    CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  CONSTRAINT team_channels_purpose_check CHECK (char_length(purpose) <= 200),
  CONSTRAINT team_channels_general_check
    CHECK (NOT general OR archived_at IS NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS team_channels_one_general
  ON osirus.team_channels (team_id) WHERE general;
CREATE UNIQUE INDEX IF NOT EXISTS team_channels_open_name
  ON osirus.team_channels (team_id, lower(btrim(name)))
  WHERE archived_at IS NULL;

CREATE OR REPLACE FUNCTION osirus.team_channel_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  -- Every open channel is on every member's list (MAX_OPEN_CHANNELS in
  -- src/lib/teams/channel-types.ts; a test compares the two).
  max_open CONSTANT integer := 100;
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- The rows the new one will refer to, before the clock.
    PERFORM 1 FROM osirus.users u WHERE u.id = NEW.created_by FOR KEY SHARE;
    PERFORM 1 FROM osirus.teams t WHERE t.id = NEW.team_id FOR KEY SHARE;
  END IF;
  NEW.changed := COALESCE(osirus.next_channel_rev(NEW.team_id), 0);
  -- Counted while the team's turn is held, so two cannot be the last one.
  IF NEW.archived_at IS NULL
     AND (TG_OP = 'INSERT' OR OLD.archived_at IS NOT NULL)
     AND (SELECT count(*) FROM osirus.team_channels c
           WHERE c.team_id = NEW.team_id AND c.archived_at IS NULL) >= max_open
  THEN
    RAISE EXCEPTION 'too many open channels'
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS team_channels_changed ON osirus.team_channels;
CREATE TRIGGER team_channels_changed
  BEFORE INSERT OR UPDATE OF name, purpose, archived_at ON osirus.team_channels
  FOR EACH ROW EXECUTE FUNCTION osirus.team_channel_changed();

-- 3. Messages -----------------------------------------------------------------

CREATE TABLE IF NOT EXISTS osirus.team_messages (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  -- The message this one answers. There is one level: an answer to an
  -- answer belongs to the same thread.
  thread_id uuid,
  -- The clock when it was written: the order in the channel, and what "read
  -- up to here" counts in.
  position bigint NOT NULL,
  -- The clock when it last changed: edited, deleted, answered, made a task.
  changed bigint NOT NULL,
  -- ai: the AI answered. author_id is then whoever asked.
  author_kind text NOT NULL DEFAULT 'person',
  author_id uuid,
  body text NOT NULL,
  -- Written to everyone in the team, by somebody who may do that.
  everyone boolean NOT NULL DEFAULT false,
  -- Made up by the writer's page, so that sending twice writes once.
  client_key uuid,
  -- The AI's answer: to what, and how it went.
  question_id uuid,
  answer_state text,
  -- Not now(): that is when the transaction began to wait for its turn.
  created_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  edited_at timestamp with time zone,
  deleted_at timestamp with time zone,
  CONSTRAINT team_messages_pkey PRIMARY KEY (id),
  CONSTRAINT team_messages_team_key UNIQUE (team_id, id),
  CONSTRAINT team_messages_channel_key UNIQUE (team_id, channel_id, id),
  CONSTRAINT team_messages_client_key UNIQUE (author_id, client_key),
  CONSTRAINT team_messages_question_key UNIQUE (question_id),
  -- Checked at the end of a transaction. While an account or a team goes, a
  -- message can change twice (its answer ends, its author's name is taken
  -- off), and a row changed twice is checked again: in the middle of it that
  -- would be against rows that are gone before this one is.
  CONSTRAINT team_messages_channel_fkey FOREIGN KEY (team_id, channel_id)
    REFERENCES osirus.team_channels (team_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT team_messages_thread_fkey
    FOREIGN KEY (team_id, channel_id, thread_id)
    REFERENCES osirus.team_messages (team_id, channel_id, id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT team_messages_question_fkey
    FOREIGN KEY (team_id, channel_id, question_id)
    REFERENCES osirus.team_messages (team_id, channel_id, id)
    ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  -- Whoever leaves or deletes their account: what they wrote stays.
  CONSTRAINT team_messages_author_fkey FOREIGN KEY (author_id)
    REFERENCES osirus.users (id) ON DELETE SET NULL
    DEFERRABLE INITIALLY DEFERRED,
  -- working: the AI is at it. stopped: by whoever asked. refused: their
  -- budget was used up. failed: it tried and got nowhere.
  CONSTRAINT team_messages_kind_check CHECK (
    CASE author_kind
      WHEN 'person' THEN question_id IS NULL AND answer_state IS NULL
      WHEN 'ai' THEN question_id IS NOT NULL AND thread_id IS NOT NULL
        AND answer_state = ANY (ARRAY['working'::text, 'done'::text,
              'stopped'::text, 'refused'::text, 'failed'::text])
      ELSE false
    END IS TRUE
  ),
  CONSTRAINT team_messages_body_check CHECK (
    CASE
      WHEN deleted_at IS NOT NULL THEN body = ''
      WHEN author_kind = 'person'
        THEN btrim(body) <> '' AND char_length(body) <= 8000
      WHEN answer_state = 'done'
        THEN btrim(body) <> '' AND char_length(body) <= 20000
      ELSE body = ''
    END
  )
);

-- A channel page by page, a thread, what is new since a number, and what one
-- person has not read of a channel with its threads.
CREATE INDEX IF NOT EXISTS team_messages_flow_idx
  ON osirus.team_messages (channel_id, position) WHERE thread_id IS NULL;
CREATE INDEX IF NOT EXISTS team_messages_thread_idx
  ON osirus.team_messages (thread_id, position) WHERE thread_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS team_messages_changed_idx
  ON osirus.team_messages (team_id, changed);
CREATE INDEX IF NOT EXISTS team_messages_unread_idx
  ON osirus.team_messages (channel_id, position);

-- 4. Read up to here ------------------------------------------------------------

-- No row: nothing of the channel has been read.
CREATE TABLE IF NOT EXISTS osirus.team_channel_reads (
  team_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  user_id uuid NOT NULL,
  read_to bigint NOT NULL,
  CONSTRAINT team_channel_reads_pkey PRIMARY KEY (channel_id, user_id),
  CONSTRAINT team_channel_reads_channel_fkey FOREIGN KEY (team_id, channel_id)
    REFERENCES osirus.team_channels (team_id, id) ON DELETE CASCADE,
  CONSTRAINT team_channel_reads_member_fkey FOREIGN KEY (team_id, user_id)
    REFERENCES osirus.team_members (team_id, user_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS team_channel_reads_member_idx
  ON osirus.team_channel_reads (user_id);

-- 5. What the AI still has to answer ------------------------------------------------

-- Only what is open: a row goes as soon as its answer is settled. The unique
-- question_id above is what keeps it to one answer.
CREATE TABLE IF NOT EXISTS osirus.team_answer_jobs (
  message_id uuid NOT NULL,
  team_id uuid NOT NULL,
  -- On whose budget.
  asked_by uuid NOT NULL,
  asked_at timestamp with time zone NOT NULL DEFAULT clock_timestamp(),
  attempts smallint NOT NULL DEFAULT 0,
  -- When it may be tried, or tried again.
  due_at timestamp with time zone NOT NULL DEFAULT now(),
  -- The worker that has it; past this time it is taken for dead.
  lease_until timestamp with time zone,
  CONSTRAINT team_answer_jobs_pkey PRIMARY KEY (message_id),
  CONSTRAINT team_answer_jobs_message_fkey FOREIGN KEY (team_id, message_id)
    REFERENCES osirus.team_messages (team_id, id) ON DELETE CASCADE,
  CONSTRAINT team_answer_jobs_member_fkey FOREIGN KEY (team_id, asked_by)
    REFERENCES osirus.team_members (team_id, user_id) ON DELETE CASCADE
);

-- 6a. The inbox: somebody was mentioned --------------------------------------------

-- The message an entry is about, so that opening it leads there. The entry
-- holds no text of it: the inbox reads that from the message, as it is now.
ALTER TABLE osirus.notifications ADD COLUMN IF NOT EXISTS team_message_id uuid;
ALTER TABLE osirus.notifications
  DROP CONSTRAINT IF EXISTS notifications_team_message_fkey;
ALTER TABLE osirus.notifications
  ADD CONSTRAINT notifications_team_message_fkey FOREIGN KEY (team_message_id)
  REFERENCES osirus.team_messages (id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS notifications_team_message_idx
  ON osirus.notifications (team_message_id) WHERE team_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_open_mentions_idx
  ON osirus.notifications (user_id)
  WHERE kind = 'team_mention' AND read_at IS NULL;

-- The kinds that exist plus ours, as in 050.
DO $$
DECLARE
  kinds text;
BEGIN
  SELECT string_agg(quote_literal(k.kind) || '::text', ', ' ORDER BY k.kind)
    INTO kinds
    FROM (
      SELECT (regexp_matches(pg_get_constraintdef(c.oid),
                '(?<=[''{,])([a-z_]+)(?=['',}])', 'g'))[1] AS kind
        FROM pg_constraint c
       WHERE c.conname = 'notifications_kind_check'
         AND c.conrelid = 'osirus.notifications'::regclass
      UNION
      SELECT 'team_mention'
    ) k;
  ALTER TABLE osirus.notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
  EXECUTE format(
    'ALTER TABLE osirus.notifications ADD CONSTRAINT notifications_kind_check CHECK (kind = ANY (ARRAY[%s]))',
    kinds
  );
END
$$;

-- 6b. A task made from a message ---------------------------------------------------

-- One task per message. It outlives the message's text: what is to be done
-- stands in the task itself.
ALTER TABLE osirus.team_tasks ADD COLUMN IF NOT EXISTS message_id uuid;
ALTER TABLE osirus.team_tasks DROP CONSTRAINT IF EXISTS team_tasks_message_fkey;
ALTER TABLE osirus.team_tasks
  ADD CONSTRAINT team_tasks_message_fkey FOREIGN KEY (team_id, message_id)
  REFERENCES osirus.team_messages (team_id, id)
  ON DELETE SET NULL (message_id);
CREATE UNIQUE INDEX IF NOT EXISTS team_tasks_message_key
  ON osirus.team_tasks (message_id) WHERE message_id IS NOT NULL;
-- Set when the task is created, never changed.
GRANT INSERT (message_id) ON osirus.team_tasks TO osirus_app;

-- The message shows its task: a change to one is a change to the other.
CREATE OR REPLACE FUNCTION osirus.team_task_of_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  task osirus.team_tasks%ROWTYPE;
  turn bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    task := OLD;
  ELSE
    task := NEW;
  END IF;
  IF task.message_id IS NOT NULL THEN
    turn := osirus.next_channel_rev(task.team_id);
    -- Without a turn the whole team is going, message and all.
    UPDATE osirus.team_messages m SET changed = turn
     WHERE m.id = task.message_id AND turn IS NOT NULL;
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS team_tasks_message ON osirus.team_tasks;
CREATE TRIGGER team_tasks_message
  AFTER INSERT OR DELETE OR UPDATE OF title, state, assignee_id
  ON osirus.team_tasks
  FOR EACH ROW EXECUTE FUNCTION osirus.team_task_of_message();

-- The parts the functions share -------------------------------------------------------

-- The team's turn for a person who writes. The people an entry will refer
-- to are held first: somebody whose account is being deleted at this moment
-- has them already and waits for the clock.
CREATE OR REPLACE FUNCTION osirus.take_channel_turn(
  p_team uuid,
  p_person uuid,
  p_others uuid[]
)
RETURNS bigint
LANGUAGE plpgsql
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
BEGIN
  PERFORM 1 FROM osirus.users u
    WHERE u.id = p_person OR u.id = ANY (p_others)
    ORDER BY u.id FOR KEY SHARE;
  PERFORM 1 FROM osirus.team_members m
    WHERE m.team_id = p_team AND m.user_id = p_person FOR KEY SHARE;
  RETURN osirus.next_channel_rev(p_team);
END;
$function$;

-- Whom a message is addressed to: the colleagues it names, or everyone when
-- whoever writes may call on everyone. Never the writer.
CREATE OR REPLACE FUNCTION osirus.addressed_in_team(
  p_team uuid,
  p_named uuid[],
  p_everyone boolean
)
RETURNS uuid[]
LANGUAGE sql
STABLE
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  SELECT COALESCE(array_agg(m.user_id), '{}'::uuid[])
    FROM osirus.team_members m
   WHERE m.team_id = p_team
     AND m.user_id <> osirus.current_user_id()
     AND (m.user_id = ANY (p_named)
          OR (p_everyone AND osirus.is_team_admin(p_team)));
$function$;

-- The inbox entries of a message: one for each person it is addressed to
-- now, none for anybody it no longer names.
CREATE OR REPLACE FUNCTION osirus.tell_mentioned(
  p_message uuid,
  p_people uuid[],
  p_notice text
)
RETURNS void
LANGUAGE sql
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  DELETE FROM osirus.notifications n
   WHERE n.team_message_id = p_message AND n.user_id <> ALL (p_people);
  INSERT INTO osirus.notifications
    (organization_id, workspace_id, user_id, kind, title, team_message_id,
     dedupe_key)
  SELECT home.organization_id, home.workspace_id, m.user_id, 'team_mention',
         left(p_notice, 200), t.id, format('team-mention:%s', t.id)
    FROM osirus.team_messages t
    -- Asked again here: they may have left while the turn was awaited.
    JOIN osirus.team_members m
      ON m.team_id = t.team_id AND m.user_id = ANY (p_people)
   CROSS JOIN LATERAL (
     SELECT w.organization_id, w.workspace_id
       FROM osirus.workspace_memberships w
      WHERE w.user_id = m.user_id
      ORDER BY w.created_at
      LIMIT 1
   ) home
   WHERE t.id = p_message
  ON CONFLICT (user_id, dedupe_key) DO NOTHING;
$function$;

-- Ask the AI: its answer stands in the thread from now on, still empty, and
-- a worker is to fill it. Null when the question has its answer already.
CREATE OR REPLACE FUNCTION osirus.open_team_answer(p_question uuid)
RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  asked osirus.team_messages%ROWTYPE;
  turn bigint;
  answer uuid;
BEGIN
  SELECT * INTO asked FROM osirus.team_messages m WHERE m.id = p_question;
  turn := osirus.next_channel_rev(asked.team_id);
  INSERT INTO osirus.team_messages
    (team_id, channel_id, thread_id, position, changed, author_kind,
     author_id, body, question_id, answer_state)
  VALUES (asked.team_id, asked.channel_id, COALESCE(asked.thread_id, asked.id),
          turn, turn, 'ai', asked.author_id, '', asked.id, 'working')
  ON CONFLICT (question_id) DO NOTHING
  RETURNING id INTO answer;
  IF answer IS NULL THEN
    RETURN NULL;
  END IF;
  INSERT INTO osirus.team_answer_jobs (message_id, team_id, asked_by)
  VALUES (answer, asked.team_id, asked.author_id);
  -- The message above the thread shows that somebody is writing.
  UPDATE osirus.team_messages m SET changed = turn
   WHERE m.id = COALESCE(asked.thread_id, asked.id);
  RETURN answer;
END;
$function$;

-- End answers that will not come, in the way p_state says.
CREATE OR REPLACE FUNCTION osirus.end_team_answers(
  p_answers uuid[],
  p_state text,
  p_turn bigint
)
RETURNS void
LANGUAGE sql
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  DELETE FROM osirus.team_answer_jobs j WHERE j.message_id = ANY (p_answers);
  WITH ended AS (
    UPDATE osirus.team_messages m
       SET answer_state = p_state, changed = COALESCE(p_turn, m.changed)
     WHERE m.id = ANY (p_answers) AND m.answer_state = 'working'
    RETURNING m.thread_id
  )
  UPDATE osirus.team_messages above
     SET changed = COALESCE(p_turn, above.changed)
   WHERE above.id IN (SELECT e.thread_id FROM ended e);
$function$;

-- Writing ------------------------------------------------------------------------------

-- Write a message, and with it whatever follows from it: the entries for
-- those it mentions, and the AI's turn when it asks the AI. All or nothing,
-- and once per key however often it is sent.
--
-- Returns posted, no_channel, no_thread, no_seat or archived.
CREATE OR REPLACE FUNCTION osirus.post_team_message(
  p_channel uuid,
  p_thread uuid,
  p_body text,
  p_key uuid,
  p_named uuid[],
  p_everyone boolean,
  p_asks_ai boolean,
  p_notice text
)
RETURNS TABLE (outcome text, message uuid, answer uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  person uuid := osirus.current_user_id();
  team uuid;
  people uuid[];
  above uuid;
  written uuid;
  reply uuid;
  turn bigint;
BEGIN
  SELECT c.team_id INTO team
    FROM osirus.team_channels c
    JOIN osirus.team_members m ON m.team_id = c.team_id AND m.user_id = person
   WHERE c.id = p_channel;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_channel'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;
  people := osirus.addressed_in_team(team, p_named, p_everyone);
  turn := osirus.take_channel_turn(team, person, people);
  IF turn IS NULL THEN
    -- The team was deleted while the turn was awaited.
    RETURN QUERY SELECT 'no_channel'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;

  -- From here on nobody else in the team writes. Sent before?
  SELECT m.id INTO written
    FROM osirus.team_messages m
   WHERE m.author_id = person AND m.client_key = p_key
     AND m.channel_id = p_channel;
  IF FOUND THEN
    RETURN QUERY SELECT 'posted'::text, written,
      (SELECT a.id FROM osirus.team_messages a WHERE a.question_id = written);
    RETURN;
  END IF;
  IF NOT osirus.holds_team_seat(team, person) THEN
    RETURN QUERY SELECT 'no_seat'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM osirus.team_channels c
              WHERE c.id = p_channel AND c.archived_at IS NOT NULL) THEN
    RETURN QUERY SELECT 'archived'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;
  IF p_thread IS NOT NULL THEN
    SELECT COALESCE(m.thread_id, m.id) INTO above
      FROM osirus.team_messages m
     WHERE m.id = p_thread AND m.channel_id = p_channel;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'no_thread'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;
  END IF;

  INSERT INTO osirus.team_messages
    (team_id, channel_id, thread_id, position, changed, author_id, body,
     everyone, client_key)
  VALUES (team, p_channel, above, turn, turn, person, p_body,
          p_everyone AND osirus.is_team_admin(team), p_key)
  RETURNING id INTO written;
  UPDATE osirus.team_messages m SET changed = turn WHERE m.id = above;
  PERFORM osirus.tell_mentioned(written, people, p_notice);
  IF p_asks_ai THEN
    reply := osirus.open_team_answer(written);
  END IF;
  RETURN QUERY SELECT 'posted'::text, written, reply;
END;
$function$;

-- Change what one has written. Whoever is named only now hears of it, and
-- the AI answers when it is asked only now.
--
-- Returns edited, no_message, no_seat or archived.
CREATE OR REPLACE FUNCTION osirus.edit_team_message(
  p_message uuid,
  p_body text,
  p_named uuid[],
  p_everyone boolean,
  p_asks_ai boolean,
  p_notice text
)
RETURNS TABLE (outcome text, answer uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  person uuid := osirus.current_user_id();
  written osirus.team_messages%ROWTYPE;
  people uuid[];
  reply uuid;
  turn bigint;
BEGIN
  SELECT t.* INTO written
    FROM osirus.team_messages t
    JOIN osirus.team_members m ON m.team_id = t.team_id AND m.user_id = person
   WHERE t.id = p_message AND t.author_id = person AND t.author_kind = 'person';
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_message'::text, NULL::uuid;
    RETURN;
  END IF;
  people := osirus.addressed_in_team(written.team_id, p_named, p_everyone);
  turn := osirus.take_channel_turn(written.team_id, person, people);
  IF NOT osirus.holds_team_seat(written.team_id, person) THEN
    RETURN QUERY SELECT 'no_seat'::text, NULL::uuid;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM osirus.team_channels c
              WHERE c.id = written.channel_id AND c.archived_at IS NOT NULL) THEN
    RETURN QUERY SELECT 'archived'::text, NULL::uuid;
    RETURN;
  END IF;

  UPDATE osirus.team_messages m
     SET body = p_body,
         everyone = p_everyone AND osirus.is_team_admin(m.team_id),
         edited_at = CASE WHEN m.body = p_body THEN m.edited_at ELSE now() END,
         changed = turn
   WHERE m.id = p_message AND m.deleted_at IS NULL;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_message'::text, NULL::uuid;
    RETURN;
  END IF;
  PERFORM osirus.tell_mentioned(p_message, people, p_notice);
  IF p_asks_ai THEN
    reply := osirus.open_team_answer(p_message);
  END IF;
  RETURN QUERY SELECT 'edited'::text, reply;
END;
$function$;

-- Take a message back: one's own, or anyone's for whoever manages the team.
-- Possible without a seat and in a closed channel too: nobody should have to
-- leave their words standing. True when it is gone.
CREATE OR REPLACE FUNCTION osirus.delete_team_message(p_message uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  person uuid := osirus.current_user_id();
  written osirus.team_messages%ROWTYPE;
  turn bigint;
BEGIN
  SELECT t.* INTO written
    FROM osirus.team_messages t
    JOIN osirus.team_members m ON m.team_id = t.team_id AND m.user_id = person
   WHERE t.id = p_message
     AND (t.author_id = person OR m.role = ANY (ARRAY['owner'::text, 'admin'::text]));
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  turn := osirus.next_channel_rev(written.team_id);
  -- An answer nobody will see, or to a question that is gone, is not
  -- written to its end.
  PERFORM osirus.end_team_answers(ARRAY(
    SELECT a.id FROM osirus.team_messages a
     WHERE (a.id = p_message OR a.question_id = p_message)
       AND a.answer_state = 'working'), 'stopped', turn);
  UPDATE osirus.team_messages m
     SET body = '', everyone = false, edited_at = NULL,
         deleted_at = clock_timestamp(), changed = turn
   WHERE m.id = p_message AND m.deleted_at IS NULL;
  UPDATE osirus.team_messages m SET changed = turn
   WHERE m.id = written.thread_id;
  DELETE FROM osirus.notifications n WHERE n.team_message_id = p_message;
  RETURN true;
END;
$function$;

-- Read up to p_to: the channel, or with p_thread one of its threads. The
-- mentions in what was read are done with; those in a thread stay in the
-- inbox until the thread itself was open.
CREATE OR REPLACE FUNCTION osirus.read_team_channel(
  p_channel uuid,
  p_to bigint,
  p_thread uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  person uuid := osirus.current_user_id();
BEGIN
  IF p_thread IS NULL THEN
    INSERT INTO osirus.team_channel_reads AS mine
      (team_id, channel_id, user_id, read_to)
    -- Not past the clock: what comes next would count as read.
    SELECT c.team_id, c.id, m.user_id, LEAST(p_to, k.rev)
      FROM osirus.team_channels c
      JOIN osirus.team_members m ON m.team_id = c.team_id AND m.user_id = person
      JOIN osirus.team_channel_clocks k ON k.team_id = c.team_id
     WHERE c.id = p_channel
    ON CONFLICT (channel_id, user_id) DO UPDATE SET read_to = EXCLUDED.read_to
      WHERE mine.read_to < EXCLUDED.read_to;
  END IF;
  UPDATE osirus.notifications n SET read_at = now()
    FROM osirus.team_messages m
   WHERE n.user_id = person AND n.kind = 'team_mention' AND n.read_at IS NULL
     AND m.id = n.team_message_id AND m.channel_id = p_channel
     AND (m.thread_id IS NOT DISTINCT FROM p_thread OR m.id = p_thread)
     AND m.position <= p_to;
END;
$function$;

-- The AI's answers ---------------------------------------------------------------------

-- Stop an answer that is still being written: whoever asked for it.
CREATE OR REPLACE FUNCTION osirus.stop_team_answer(p_answer uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  team uuid;
BEGIN
  SELECT t.team_id INTO team
    FROM osirus.team_messages t
    JOIN osirus.team_members m
      ON m.team_id = t.team_id AND m.user_id = t.author_id
   WHERE t.id = p_answer AND t.author_kind = 'ai'
     AND t.author_id = osirus.current_user_id();
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM osirus.end_team_answers(ARRAY[p_answer], 'stopped',
                                  osirus.next_channel_rev(team));
  RETURN true;
END;
$function$;

-- Ask once more after an answer that did not come. The same answer is opened
-- again, so there is still one per question.
--
-- Returns asked, no_message, no_seat or archived.
CREATE OR REPLACE FUNCTION osirus.repeat_team_answer(p_answer uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  person uuid := osirus.current_user_id();
  given osirus.team_messages%ROWTYPE;
  turn bigint;
BEGIN
  SELECT t.* INTO given
    FROM osirus.team_messages t
    JOIN osirus.team_members m ON m.team_id = t.team_id AND m.user_id = person
   WHERE t.id = p_answer AND t.author_kind = 'ai' AND t.author_id = person;
  IF NOT FOUND THEN
    RETURN 'no_message';
  END IF;
  turn := osirus.take_channel_turn(given.team_id, person, '{}'::uuid[]);
  IF NOT osirus.holds_team_seat(given.team_id, person) THEN
    RETURN 'no_seat';
  END IF;
  IF EXISTS (SELECT 1 FROM osirus.team_channels c
              WHERE c.id = given.channel_id AND c.archived_at IS NOT NULL) THEN
    RETURN 'archived';
  END IF;
  UPDATE osirus.team_messages m SET answer_state = 'working', changed = turn
   WHERE m.id = p_answer AND m.deleted_at IS NULL
     AND m.answer_state = ANY (ARRAY['stopped'::text, 'refused'::text, 'failed'::text])
     AND EXISTS (SELECT 1 FROM osirus.team_messages q
                  WHERE q.id = m.question_id AND q.deleted_at IS NULL);
  IF NOT FOUND THEN
    -- Being written already, or there is nothing to answer any more.
    RETURN CASE
      WHEN EXISTS (SELECT 1 FROM osirus.team_answer_jobs j
                    WHERE j.message_id = p_answer) THEN 'asked'
      ELSE 'no_message' END;
  END IF;
  INSERT INTO osirus.team_answer_jobs (message_id, team_id, asked_by)
  VALUES (p_answer, given.team_id, person);
  UPDATE osirus.team_messages m SET changed = turn WHERE m.id = given.thread_id;
  RETURN 'asked';
END;
$function$;

-- Whose questions a worker should take up now.
CREATE OR REPLACE FUNCTION osirus.due_team_answers()
RETURNS TABLE (person uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
BEGIN
  IF NOT osirus.is_system() THEN
    RAISE EXCEPTION 'system caller only';
  END IF;
  RETURN QUERY
    SELECT DISTINCT j.asked_by
      FROM osirus.team_answer_jobs j
     WHERE j.due_at <= now()
       AND (j.lease_until IS NULL OR j.lease_until <= now())
     LIMIT 5000;
END;
$function$;

-- Take a person's next question. Everyone who asks waits on the person's row,
-- and only one of their questions is worked on at a time: the calls all run
-- on the same budget, which is looked at before each.
--
-- Returns claimed; wait, with the seconds until there is something to do
-- again; or none.
CREATE OR REPLACE FUNCTION osirus.claim_team_answer(p_person uuid)
RETURNS TABLE (outcome text, answer uuid, attempt integer, seconds integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  -- Longer than one call may take with everything around it (ANSWER_MS in
  -- src/lib/teams/answer-run.ts).
  lease CONSTANT interval := interval '3 minutes';
  max_attempts CONSTANT integer := 2;
  team uuid;
  hopeless uuid[];
  next osirus.team_answer_jobs%ROWTYPE;
  later timestamp with time zone;
BEGIN
  IF NOT osirus.is_system() THEN
    RAISE EXCEPTION 'system caller only';
  END IF;
  SELECT m.team_id INTO team
    FROM osirus.team_members m WHERE m.user_id = p_person FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'none'::text, NULL::uuid, 0, 0;
    RETURN;
  END IF;

  -- Two workers began and never came back, or the seat is gone meanwhile:
  -- said in the thread, instead of writing there for ever.
  hopeless := ARRAY(
    SELECT j.message_id FROM osirus.team_answer_jobs j
     WHERE j.asked_by = p_person
       AND (j.lease_until IS NULL OR j.lease_until <= now())
       AND (j.attempts >= max_attempts
            OR NOT osirus.holds_team_seat(team, p_person)));
  IF cardinality(hopeless) > 0 THEN
    PERFORM osirus.end_team_answers(hopeless, 'failed',
                                    osirus.next_channel_rev(team));
  END IF;

  SELECT max(j.lease_until) INTO later
    FROM osirus.team_answer_jobs j
   WHERE j.asked_by = p_person AND j.lease_until > now();
  IF later IS NULL THEN
    -- One that is being stopped at this moment is passed over.
    SELECT * INTO next
      FROM osirus.team_answer_jobs j
     WHERE j.asked_by = p_person AND j.due_at <= now()
     ORDER BY j.asked_at, j.message_id
     LIMIT 1
     FOR UPDATE SKIP LOCKED;
    IF FOUND THEN
      UPDATE osirus.team_answer_jobs j
         SET attempts = next.attempts + 1, lease_until = now() + lease
       WHERE j.message_id = next.message_id;
      RETURN QUERY SELECT 'claimed'::text, next.message_id,
                          next.attempts + 1, 0;
      RETURN;
    END IF;
    SELECT min(j.due_at) INTO later
      FROM osirus.team_answer_jobs j WHERE j.asked_by = p_person;
  END IF;
  IF later IS NULL THEN
    RETURN QUERY SELECT 'none'::text, NULL::uuid, 0, 0;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'wait'::text, NULL::uuid, 0,
    GREATEST(ceil(extract(epoch FROM later - now()))::integer, 1);
END;
$function$;

-- How a claimed question went. A worker whose claim has ended meanwhile, or
-- whose answer was stopped, writes nothing.
--
-- p_result  answer: p_text is the AI's answer.
--           refused: the budget of whoever asked is used up.
--           failed: given up.
--           again: this attempt failed, another one at p_again.
-- Returns   done, refused, failed, waiting or lost.
CREATE OR REPLACE FUNCTION osirus.finish_team_answer(
  p_answer uuid,
  p_attempt integer,
  p_result text,
  p_text text,
  p_again timestamp with time zone
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  team uuid;
  turn bigint;
BEGIN
  IF NOT osirus.is_system() THEN
    RAISE EXCEPTION 'system caller only';
  END IF;
  IF p_result = 'again' THEN
    UPDATE osirus.team_answer_jobs j
       SET lease_until = NULL, due_at = p_again
     WHERE j.message_id = p_answer AND j.attempts = p_attempt;
    RETURN CASE WHEN FOUND THEN 'waiting' ELSE 'lost' END;
  END IF;

  SELECT j.team_id INTO team
    FROM osirus.team_answer_jobs j WHERE j.message_id = p_answer;
  turn := osirus.next_channel_rev(team);
  -- Only now, with the team's turn: until here it could still be stopped.
  DELETE FROM osirus.team_answer_jobs j
   WHERE j.message_id = p_answer AND j.attempts = p_attempt;
  IF NOT FOUND THEN
    RETURN 'lost';
  END IF;
  IF p_result = 'answer' THEN
    -- It stands where it arrived, not where it was asked for: whoever has
    -- read past the question meanwhile still finds it unread.
    UPDATE osirus.team_messages m
       SET body = p_text, answer_state = 'done', position = turn,
           changed = turn, created_at = clock_timestamp()
     WHERE m.id = p_answer;
    UPDATE osirus.team_messages above SET changed = turn
      FROM osirus.team_messages m
     WHERE m.id = p_answer AND above.id = m.thread_id;
    RETURN 'done';
  END IF;
  PERFORM osirus.end_team_answers(ARRAY[p_answer], p_result, turn);
  RETURN p_result;
END;
$function$;

-- 6c. People come, go and are away ------------------------------------------------------

CREATE OR REPLACE FUNCTION osirus.open_team_channels(p_team uuid)
RETURNS void
LANGUAGE sql
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  INSERT INTO osirus.team_channel_clocks (team_id) VALUES (p_team)
  ON CONFLICT DO NOTHING;
  INSERT INTO osirus.team_channels (team_id, name, purpose, general)
  VALUES (p_team, 'Allgemein', 'Für alles, was das ganze Team angeht.', true)
  ON CONFLICT DO NOTHING;
$function$;

CREATE OR REPLACE FUNCTION osirus.team_opens_channels()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
BEGIN
  PERFORM osirus.open_team_channels(NEW.id);
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS teams_open_channels ON osirus.teams;
CREATE TRIGGER teams_open_channels AFTER INSERT ON osirus.teams
  FOR EACH ROW EXECUTE FUNCTION osirus.team_opens_channels();

-- Before anything else of the team goes: whoever is writing right now
-- finishes first, and whoever comes later finds no turn to take.
CREATE OR REPLACE FUNCTION osirus.team_closes_channels()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
BEGIN
  PERFORM 1 FROM osirus.team_tasks t
    WHERE t.team_id = OLD.id AND t.message_id IS NOT NULL
    ORDER BY t.id FOR UPDATE;
  PERFORM 1 FROM osirus.team_channels c
    WHERE c.team_id = OLD.id ORDER BY c.id FOR NO KEY UPDATE;
  DELETE FROM osirus.team_channel_clocks c WHERE c.team_id = OLD.id;
  RETURN OLD;
END;
$function$;

DROP TRIGGER IF EXISTS teams_close_channels ON osirus.teams;
CREATE TRIGGER teams_close_channels BEFORE DELETE ON osirus.teams
  FOR EACH ROW EXECUTE FUNCTION osirus.team_closes_channels();

-- What was written before somebody joined is there to read, but it is not
-- news to them.
CREATE OR REPLACE FUNCTION osirus.team_member_joins()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  turn bigint := osirus.next_channel_rev(NEW.team_id, true);
BEGIN
  INSERT INTO osirus.team_channel_reads (team_id, channel_id, user_id, read_to)
  SELECT c.team_id, c.id, NEW.user_id, turn
    FROM osirus.team_channels c
   WHERE c.team_id = NEW.team_id;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS team_members_join_channels ON osirus.team_members;
CREATE TRIGGER team_members_join_channels AFTER INSERT ON osirus.team_members
  FOR EACH ROW EXECUTE FUNCTION osirus.team_member_joins();

-- Before the row goes, because the open questions go with it: nobody is left
-- to pay for them, and nothing of the team stays in the person's inbox.
CREATE OR REPLACE FUNCTION osirus.team_member_leaves()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  turn bigint;
BEGIN
  -- The tasks and channels that are about to lose this person.
  PERFORM 1 FROM osirus.team_tasks t
    WHERE t.team_id = OLD.team_id AND t.message_id IS NOT NULL
      AND (t.assignee_id = OLD.user_id OR t.created_by = OLD.user_id)
    ORDER BY t.id FOR NO KEY UPDATE;
  PERFORM 1 FROM osirus.team_channels c
    WHERE c.team_id = OLD.team_id AND c.created_by = OLD.user_id
    ORDER BY c.id FOR NO KEY UPDATE;
  turn := osirus.next_channel_rev(OLD.team_id, true);
  IF turn IS NULL THEN
    -- The whole team is going, and takes all of this along.
    RETURN OLD;
  END IF;
  PERFORM osirus.end_team_answers(ARRAY(
    SELECT j.message_id FROM osirus.team_answer_jobs j
     WHERE j.team_id = OLD.team_id AND j.asked_by = OLD.user_id),
    'stopped', turn);
  DELETE FROM osirus.notifications n
   USING osirus.team_messages m
   WHERE n.user_id = OLD.user_id AND m.id = n.team_message_id
     AND m.team_id = OLD.team_id;
  RETURN OLD;
END;
$function$;

DROP TRIGGER IF EXISTS team_members_leave_channels ON osirus.team_members;
CREATE TRIGGER team_members_leave_channels BEFORE DELETE ON osirus.team_members
  FOR EACH ROW EXECUTE FUNCTION osirus.team_member_leaves();

CREATE OR REPLACE FUNCTION osirus.team_people_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
BEGIN
  PERFORM osirus.next_channel_rev(NEW.team_id, true);
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS team_members_people ON osirus.team_members;
CREATE TRIGGER team_members_people
  AFTER UPDATE OF role, job_title ON osirus.team_members
  FOR EACH ROW EXECUTE FUNCTION osirus.team_people_changed();
DROP TRIGGER IF EXISTS team_absences_people ON osirus.team_absences;
CREATE TRIGGER team_absences_people
  AFTER INSERT OR UPDATE OF until, ended_at ON osirus.team_absences
  FOR EACH ROW EXECUTE FUNCTION osirus.team_people_changed();

-- For the same reason as with the messages. The history of a task names whoever
-- created it for themselves twice. When a lead deleted their account, the
-- entry was checked against a task that was gone already, and the account
-- stayed.
ALTER TABLE osirus.team_task_events
  DROP CONSTRAINT IF EXISTS team_task_events_task_fkey;
ALTER TABLE osirus.team_task_events
  ADD CONSTRAINT team_task_events_task_fkey FOREIGN KEY (team_id, task_id)
  REFERENCES osirus.team_tasks (team_id, id) ON DELETE CASCADE
  DEFERRABLE INITIALLY DEFERRED;

-- The teams there are already.
SELECT osirus.open_team_channels(t.id)
  FROM osirus.teams t
 WHERE NOT EXISTS (SELECT 1 FROM osirus.team_channels c
                    WHERE c.team_id = t.id AND c.general);

-- 7. Search ----------------------------------------------------------------------------

-- The words of a message as German counts them, and its team as one more
-- word: the index then finds a team's own messages without going through
-- those of all the others.
CREATE OR REPLACE FUNCTION osirus.team_message_words(p_team uuid, p_body text)
RETURNS tsvector
LANGUAGE sql
IMMUTABLE
AS $function$
  SELECT pg_catalog.to_tsvector('pg_catalog.german'::pg_catalog.regconfig, p_body)
      || pg_catalog.array_to_tsvector(ARRAY[p_team::text]);
$function$;

CREATE INDEX IF NOT EXISTS team_messages_words_idx
  ON osirus.team_messages USING gin (osirus.team_message_words(team_id, body));

-- The messages of the caller's team with all these words, newest first; the
-- beginning of a word is enough. In the text the found words stand between
-- U+E000 and U+E001, which nobody types. A function, because the policies
-- would keep a text search from using the index: it asks for the team itself.
CREATE OR REPLACE FUNCTION osirus.search_team_messages(
  p_text text,
  p_before bigint,
  p_limit integer
)
RETURNS TABLE (
  id uuid,
  channel_id uuid,
  thread_id uuid,
  author_kind text,
  author_id uuid,
  "position" bigint,
  created_at timestamp with time zone,
  marked text
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  team uuid := (SELECT m.team_id FROM osirus.team_members m
                 WHERE m.user_id = osirus.current_user_id());
  words tsquery := websearch_to_tsquery('pg_catalog.german', p_text);
BEGIN
  IF team IS NULL OR numnode(words) = 0 THEN
    RETURN;
  END IF;
  words := regexp_replace(words::text, '''(?=[ )]|$)', ''':*', 'g')::tsquery;
  RETURN QUERY
    SELECT hit.id, hit.channel_id, hit.thread_id, hit.author_kind,
           hit.author_id, hit.position, hit.created_at,
           ts_headline('pg_catalog.german', hit.body, words,
             format('StartSel="%s", StopSel="%s", HighlightAll=true',
                    U&'\E000', U&'\E001'))
      FROM (
        SELECT m.*
          FROM osirus.team_messages m
         WHERE m.team_id = team
           AND osirus.team_message_words(m.team_id, m.body)
               @@ (quote_literal(team::text)::tsquery && words)
           AND (p_before IS NULL OR m.position < p_before)
         ORDER BY m.position DESC
         LIMIT LEAST(p_limit, 50)
      ) hit
     ORDER BY hit.position DESC;
END;
$function$;

-- 8. Policies and grants ---------------------------------------------------------------

ALTER TABLE osirus.team_channel_clocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_channel_clocks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_channel_clocks_read ON osirus.team_channel_clocks;
CREATE POLICY team_channel_clocks_read ON osirus.team_channel_clocks
  AS PERMISSIVE FOR SELECT TO public
  USING (osirus.is_team_member(team_id));

ALTER TABLE osirus.team_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_channels FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_channels_read ON osirus.team_channels;
CREATE POLICY team_channels_read ON osirus.team_channels
  AS PERMISSIVE FOR SELECT TO public
  USING (osirus.is_team_member(team_id));
DROP POLICY IF EXISTS team_channels_insert ON osirus.team_channels;
CREATE POLICY team_channels_insert ON osirus.team_channels
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (
    created_by = osirus.current_user_id()
    AND osirus.holds_team_seat(team_id, osirus.current_user_id())
  );
-- Renamed, closed and opened again by whoever made it and by the admins.
-- Never deleted: there is no policy and no right for that.
DROP POLICY IF EXISTS team_channels_update ON osirus.team_channels;
CREATE POLICY team_channels_update ON osirus.team_channels
  AS PERMISSIVE FOR UPDATE TO public
  USING (
    NOT general
    AND osirus.holds_team_seat(team_id, osirus.current_user_id())
    AND (created_by = osirus.current_user_id() OR osirus.is_team_admin(team_id))
  )
  WITH CHECK (
    NOT general
    AND osirus.holds_team_seat(team_id, osirus.current_user_id())
    AND (created_by = osirus.current_user_id() OR osirus.is_team_admin(team_id))
  );

ALTER TABLE osirus.team_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_messages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_messages_read ON osirus.team_messages;
CREATE POLICY team_messages_read ON osirus.team_messages
  AS PERMISSIVE FOR SELECT TO public
  USING (osirus.is_team_member(team_id));

ALTER TABLE osirus.team_channel_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_channel_reads FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_channel_reads_own ON osirus.team_channel_reads;
CREATE POLICY team_channel_reads_own ON osirus.team_channel_reads
  AS PERMISSIVE FOR SELECT TO public
  USING (user_id = osirus.current_user_id());

ALTER TABLE osirus.team_answer_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_answer_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_answer_jobs_system ON osirus.team_answer_jobs;
CREATE POLICY team_answer_jobs_system ON osirus.team_answer_jobs
  AS PERMISSIVE FOR SELECT TO public
  USING (osirus.is_system());

-- 007 grants every verb on a new table; taken back, down to what a person may
-- do directly. Messages, clocks and read marks are written by the functions
-- above, jobs are nobody's but theirs.
REVOKE ALL ON osirus.team_channel_clocks, osirus.team_channels,
  osirus.team_messages, osirus.team_channel_reads, osirus.team_answer_jobs
  FROM osirus_app;
GRANT SELECT ON osirus.team_channel_clocks, osirus.team_channels,
  osirus.team_messages, osirus.team_channel_reads, osirus.team_answer_jobs
  TO osirus_app;
GRANT INSERT (team_id, name, purpose, created_by) ON osirus.team_channels
  TO osirus_app;
GRANT UPDATE (name, purpose, archived_at) ON osirus.team_channels
  TO osirus_app;

REVOKE ALL ON FUNCTION osirus.next_channel_rev(uuid, boolean)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.next_channel_rev(uuid, boolean)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_channel_changed()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_channel_changed()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_task_of_message()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_task_of_message()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.take_channel_turn(uuid, uuid, uuid[])
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.take_channel_turn(uuid, uuid, uuid[])
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.addressed_in_team(uuid, uuid[], boolean)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.addressed_in_team(uuid, uuid[], boolean)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.tell_mentioned(uuid, uuid[], text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.tell_mentioned(uuid, uuid[], text)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.open_team_answer(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.open_team_answer(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.end_team_answers(uuid[], text, bigint)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.end_team_answers(uuid[], text, bigint)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.open_team_channels(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.open_team_channels(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_opens_channels()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_opens_channels()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_closes_channels()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_closes_channels()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_member_joins()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_member_joins()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_member_leaves()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_member_leaves()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_people_changed()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_people_changed()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.post_team_message(uuid, uuid, text, uuid, uuid[], boolean, boolean, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.post_team_message(uuid, uuid, text, uuid, uuid[], boolean, boolean, text)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.edit_team_message(uuid, text, uuid[], boolean, boolean, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.edit_team_message(uuid, text, uuid[], boolean, boolean, text)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.delete_team_message(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.delete_team_message(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.read_team_channel(uuid, bigint, uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.read_team_channel(uuid, bigint, uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.stop_team_answer(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.stop_team_answer(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.repeat_team_answer(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.repeat_team_answer(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.due_team_answers()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.due_team_answers()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.claim_team_answer(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.claim_team_answer(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.finish_team_answer(uuid, integer, text, text, timestamp with time zone)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.finish_team_answer(uuid, integer, text, text, timestamp with time zone)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_message_words(uuid, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_message_words(uuid, text)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.search_team_messages(text, bigint, integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.search_team_messages(text, bigint, integer)
  TO osirus_app;
