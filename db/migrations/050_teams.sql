-- Teams: the people of one company in one place, on seats paid together.
--
-- A team is a layer of its own. Nobody's chats, bots, code or connections
-- become visible through it: those stay in each person's own workspace.
-- What a team shares is in the tables of this file, and only there.
--
-- 1. billing_subscriptions.quantity: how many seats a subscription pays for
--    (always 1 for a plan of one person), and the two plans sold per seat.
-- 2. teams: the name, who leads it, and its plan, seats and state. The last
--    three follow the lead's subscription at Stripe: a trigger writes them
--    in the same transaction in which the webhook stores the subscription,
--    so a team can never disagree with what Stripe said last. The
--    application role has no right to write them.
-- 3. team_members: a person is in one team at a time (version 1). Nobody
--    inserts a member directly; joining goes through osirus.join_team,
--    which holds the team while it counts, so two people can never take
--    the last seat.
-- 4. team_invitations: a code for one person, stored only as its SHA-256.
-- 5. team_tasks and team_task_events: the team's work, and its history. The
--    history is written by the database together with the change itself and
--    can be added to, never rewritten.
-- 6. team_absences and team_covers: who is away until when, and which of
--    their tasks the AI has taken up. A cover exists once per absence and
--    task, so no task is worked on twice.

-- 1. Seats on a subscription ------------------------------------------------

ALTER TABLE osirus.billing_subscriptions
  ADD COLUMN IF NOT EXISTS quantity integer NOT NULL DEFAULT 1;

ALTER TABLE osirus.billing_subscriptions
  DROP CONSTRAINT IF EXISTS billing_subscriptions_quantity_check;
ALTER TABLE osirus.billing_subscriptions
  ADD CONSTRAINT billing_subscriptions_quantity_check CHECK (quantity >= 0);

ALTER TABLE osirus.billing_subscriptions
  DROP CONSTRAINT IF EXISTS billing_subscriptions_plan_check;
ALTER TABLE osirus.billing_subscriptions
  ADD CONSTRAINT billing_subscriptions_plan_check
  CHECK (plan IS NULL OR plan = ANY (ARRAY[
    'pro'::text, 'developer'::text, 'ultra_100'::text, 'ultra_200'::text,
    'team'::text, 'business'::text
  ]));

-- 2. Teams ------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS osirus.teams (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  -- The person who leads the team: their subscription pays for the seats.
  owner_id uuid NOT NULL,
  plan text,
  seats integer NOT NULL DEFAULT 0,
  -- new: no seats were ever bought. active: paid. payment_due: Stripe could
  -- not collect. too_few_seats: fewer seats than the plans are sold with.
  -- ended: the subscription is over.
  state text NOT NULL DEFAULT 'new',
  current_period_end timestamp with time zone,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  -- A subscription that bills or can bill again is behind this team.
  subscription_live boolean NOT NULL DEFAULT false,
  -- The operator's own team: open without a subscription.
  complimentary boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT teams_pkey PRIMARY KEY (id),
  CONSTRAINT teams_owner_key UNIQUE (owner_id),
  CONSTRAINT teams_owner_fkey FOREIGN KEY (owner_id)
    REFERENCES osirus.users (id) ON DELETE CASCADE,
  CONSTRAINT teams_name_check CHECK (char_length(btrim(name)) BETWEEN 2 AND 80),
  CONSTRAINT teams_plan_check
    CHECK (plan IS NULL OR plan = ANY (ARRAY['team'::text, 'business'::text])),
  CONSTRAINT teams_seats_check CHECK (seats >= 0),
  CONSTRAINT teams_state_check CHECK (state = ANY (ARRAY[
    'new'::text, 'active'::text, 'payment_due'::text, 'too_few_seats'::text,
    'ended'::text
  ]))
);

CREATE TABLE IF NOT EXISTS osirus.team_members (
  team_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL,
  job_title text,
  joined_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT team_members_pkey PRIMARY KEY (team_id, user_id),
  CONSTRAINT team_members_one_team UNIQUE (user_id),
  CONSTRAINT team_members_team_fkey FOREIGN KEY (team_id)
    REFERENCES osirus.teams (id) ON DELETE CASCADE,
  CONSTRAINT team_members_user_fkey FOREIGN KEY (user_id)
    REFERENCES osirus.users (id) ON DELETE CASCADE,
  CONSTRAINT team_members_role_check
    CHECK (role = ANY (ARRAY['owner'::text, 'admin'::text, 'member'::text])),
  CONSTRAINT team_members_job_title_check
    CHECK (job_title IS NULL OR char_length(job_title) BETWEEN 1 AND 80)
);

CREATE UNIQUE INDEX IF NOT EXISTS team_members_one_owner
  ON osirus.team_members (team_id) WHERE role = 'owner';

CREATE TABLE IF NOT EXISTS osirus.team_invitations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  code_hash text NOT NULL,
  role text NOT NULL,
  -- Whom it is for, as typed by the person who invited. A note to tell the
  -- open invitations apart; removed once the invitation is used.
  email text,
  invited_by uuid,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  expires_at timestamp with time zone NOT NULL,
  accepted_at timestamp with time zone,
  accepted_by uuid,
  CONSTRAINT team_invitations_pkey PRIMARY KEY (id),
  CONSTRAINT team_invitations_code_key UNIQUE (code_hash),
  CONSTRAINT team_invitations_code_check CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT team_invitations_role_check
    CHECK (role = ANY (ARRAY['admin'::text, 'member'::text])),
  CONSTRAINT team_invitations_email_check
    CHECK (email IS NULL OR char_length(email) BETWEEN 3 AND 254),
  CONSTRAINT team_invitations_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT team_invitations_team_fkey FOREIGN KEY (team_id)
    REFERENCES osirus.teams (id) ON DELETE CASCADE,
  CONSTRAINT team_invitations_invited_by_fkey FOREIGN KEY (invited_by)
    REFERENCES osirus.users (id) ON DELETE SET NULL,
  CONSTRAINT team_invitations_accepted_by_fkey FOREIGN KEY (accepted_by)
    REFERENCES osirus.users (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS team_invitations_team_idx
  ON osirus.team_invitations (team_id, created_at DESC);

DROP TRIGGER IF EXISTS teams_touch_updated_at ON osirus.teams;
CREATE TRIGGER teams_touch_updated_at BEFORE UPDATE ON osirus.teams
  FOR EACH ROW EXECUTE FUNCTION osirus.touch_updated_at();
DROP TRIGGER IF EXISTS team_members_touch_updated_at ON osirus.team_members;
CREATE TRIGGER team_members_touch_updated_at BEFORE UPDATE ON osirus.team_members
  FOR EACH ROW EXECUTE FUNCTION osirus.touch_updated_at();

-- What a person is called among colleagues: their name, or the first half of
-- their address while they have not given one.
CREATE OR REPLACE FUNCTION osirus.person_label(p_name text, p_email text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $function$
  SELECT COALESCE(NULLIF(btrim(p_name), ''),
                  NULLIF(split_part(COALESCE(p_email, ''), '@', 1), ''));
$function$;

-- What the policies ask -------------------------------------------------------
--
-- SECURITY DEFINER, so a policy on team_members can ask about team_members
-- without recursing into itself (as in 030).

CREATE OR REPLACE FUNCTION osirus.is_team_member(p_team uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  SELECT osirus.is_system() OR EXISTS (
    SELECT 1 FROM osirus.team_members m
     WHERE m.team_id = p_team AND m.user_id = osirus.current_user_id()
  );
$function$;

CREATE OR REPLACE FUNCTION osirus.is_team_admin(p_team uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  SELECT osirus.is_system() OR EXISTS (
    SELECT 1 FROM osirus.team_members m
     WHERE m.team_id = p_team
       AND m.user_id = osirus.current_user_id()
       AND m.role = ANY (ARRAY['owner'::text, 'admin'::text])
  );
$function$;

-- Whether this person sits on a paid seat of an active team. The lead has
-- the first seat, the others in the order they joined: when fewer seats are
-- booked than there are members, those who joined last have none until
-- there is room again.
CREATE OR REPLACE FUNCTION osirus.holds_team_seat(p_team uuid, p_user uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM osirus.teams t
      JOIN osirus.team_members m ON m.team_id = t.id AND m.user_id = p_user
     WHERE t.id = p_team
       AND t.state = 'active'
       AND (
         SELECT count(*)
           FROM osirus.team_members earlier
          WHERE earlier.team_id = t.id
            AND (earlier.role <> 'owner', earlier.joined_at, earlier.user_id)
              < (m.role <> 'owner', m.joined_at, m.user_id)
       ) < t.seats
  );
$function$;

CREATE OR REPLACE FUNCTION osirus.team_has_free_seat(p_team uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM osirus.teams t
     WHERE t.id = p_team
       AND t.state = 'active'
       AND (SELECT count(*) FROM osirus.team_members m
             WHERE m.team_id = t.id) < t.seats
  );
$function$;

-- Plan, seats and state follow the subscription -------------------------------

CREATE OR REPLACE FUNCTION osirus.refresh_team_plan(p_owner uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  -- Team and Business are sold with at least this many seats
  -- (MIN_TEAM_SEATS in src/lib/billing/config.ts; a test compares the two).
  min_seats CONSTANT integer := 2;
  team osirus.teams%ROWTYPE;
  sub record;
  has_sub boolean;
BEGIN
  SELECT * INTO team FROM osirus.teams t WHERE t.owner_id = p_owner FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT s.plan, s.quantity, s.current_period_end, s.cancel_at_period_end,
         s.status = ANY (ARRAY['active'::text, 'trialing'::text]) AS paid,
         s.status = ANY (ARRAY['active'::text, 'trialing'::text,
           'past_due'::text, 'unpaid'::text, 'incomplete'::text,
           'paused'::text]) AS live
    INTO sub
    FROM osirus.billing_subscriptions s
   WHERE s.user_id = p_owner
     AND s.plan = ANY (ARRAY['team'::text, 'business'::text])
   ORDER BY 5 DESC, 6 DESC, (s.plan = 'business') DESC, s.quantity DESC,
            s.updated_at DESC
   LIMIT 1;
  has_sub := FOUND;

  IF has_sub AND sub.live THEN
    UPDATE osirus.teams t
       SET plan = sub.plan,
           seats = sub.quantity,
           state = CASE
             WHEN NOT sub.paid THEN 'payment_due'
             WHEN sub.quantity < min_seats THEN 'too_few_seats'
             ELSE 'active'
           END,
           current_period_end = sub.current_period_end,
           cancel_at_period_end = sub.cancel_at_period_end,
           subscription_live = true
     WHERE t.id = team.id;
  ELSIF team.complimentary THEN
    UPDATE osirus.teams t
       SET plan = 'business', seats = min_seats, state = 'active',
           current_period_end = NULL, cancel_at_period_end = false,
           subscription_live = false
     WHERE t.id = team.id;
  ELSIF has_sub THEN
    UPDATE osirus.teams t
       SET plan = sub.plan, seats = sub.quantity, state = 'ended',
           current_period_end = sub.current_period_end,
           cancel_at_period_end = false, subscription_live = false
     WHERE t.id = team.id;
  ELSE
    -- No seats on any subscription (any more): never bought, or the
    -- subscription was changed to a plan for one person.
    UPDATE osirus.teams t
       SET state = CASE WHEN team.plan IS NULL THEN 'new' ELSE 'ended' END,
           cancel_at_period_end = false, subscription_live = false
     WHERE t.id = team.id;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION osirus.team_subscription_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
BEGIN
  PERFORM osirus.refresh_team_plan(NEW.user_id);
  IF TG_OP = 'UPDATE' AND OLD.user_id IS DISTINCT FROM NEW.user_id THEN
    PERFORM osirus.refresh_team_plan(OLD.user_id);
  END IF;
  RETURN NULL;
END;
$function$;

-- Not on DELETE: a subscription's row goes only with its person, and then
-- the team goes too.
DROP TRIGGER IF EXISTS billing_subscriptions_team ON osirus.billing_subscriptions;
CREATE TRIGGER billing_subscriptions_team
  AFTER INSERT OR UPDATE ON osirus.billing_subscriptions
  FOR EACH ROW EXECUTE FUNCTION osirus.team_subscription_changed();

-- Whoever starts a team leads it, on its first seat. A person who is in a
-- team already cannot start another (team_members_one_team).
CREATE OR REPLACE FUNCTION osirus.team_created()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
BEGIN
  INSERT INTO osirus.team_members (team_id, user_id, role)
  VALUES (NEW.id, NEW.owner_id, 'owner');
  PERFORM osirus.refresh_team_plan(NEW.owner_id);
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS teams_created ON osirus.teams;
CREATE TRIGGER teams_created AFTER INSERT ON osirus.teams
  FOR EACH ROW EXECUTE FUNCTION osirus.team_created();

-- The operator's own team is open without a subscription, with the smallest
-- number of seats. Only the system may say so, after checking that the
-- person is a verified operator.
CREATE OR REPLACE FUNCTION osirus.open_team_for_operator(p_owner uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
BEGIN
  IF NOT osirus.is_system() THEN
    RAISE EXCEPTION 'system caller only';
  END IF;
  UPDATE osirus.teams t SET complimentary = true WHERE t.owner_id = p_owner;
  PERFORM osirus.refresh_team_plan(p_owner);
END;
$function$;

-- 3. Members ------------------------------------------------------------------

-- Who may change a member's role: whoever leads or manages the team. The
-- lead's role is fixed and cannot be given to anyone else.
CREATE OR REPLACE FUNCTION osirus.guard_team_member()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    IF OLD.role = 'owner' OR NEW.role = 'owner' THEN
      RAISE EXCEPTION 'the lead of a team cannot change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT osirus.is_team_admin(OLD.team_id) THEN
      RAISE EXCEPTION 'only an admin changes a role'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS team_members_guard ON osirus.team_members;
CREATE TRIGGER team_members_guard BEFORE UPDATE ON osirus.team_members
  FOR EACH ROW EXECUTE FUNCTION osirus.guard_team_member();

-- The people of a team, for its members: osirus.users shows a person only
-- their own row. The address goes to the admins (they have to know who
-- joined) and to the person it belongs to.
CREATE OR REPLACE FUNCTION osirus.team_roster(p_team uuid)
RETURNS TABLE (
  user_id uuid,
  display_name text,
  email text,
  role text,
  job_title text,
  joined_at timestamp with time zone,
  seated boolean
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  SELECT m.user_id,
         osirus.person_label(u.display_name, u.email),
         CASE WHEN m.user_id = osirus.current_user_id()
                OR osirus.is_team_admin(p_team) THEN u.email END,
         m.role, m.job_title, m.joined_at,
         osirus.holds_team_seat(m.team_id, m.user_id)
    FROM osirus.team_members m
    JOIN osirus.users u ON u.id = m.user_id
   WHERE m.team_id = p_team AND osirus.is_team_member(p_team)
   ORDER BY (m.role <> 'owner'), m.joined_at, m.user_id;
$function$;

-- 4. Invitations --------------------------------------------------------------

-- What an invitation says before it is accepted: which team, who invited,
-- as what. Whoever holds the code may read this and nothing else.
CREATE OR REPLACE FUNCTION osirus.team_invitation(p_code_hash text)
RETURNS TABLE (
  outcome text,
  team_name text,
  role text,
  invited_by text,
  expires_at timestamp with time zone
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  person uuid := osirus.current_user_id();
  invitation osirus.team_invitations%ROWTYPE;
  team osirus.teams%ROWTYPE;
  verdict text;
BEGIN
  IF person IS NULL THEN
    RAISE EXCEPTION 'a signed-in person is required';
  END IF;
  SELECT * INTO invitation
    FROM osirus.team_invitations i WHERE i.code_hash = p_code_hash;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text, NULL::text, NULL::text,
                        NULL::timestamp with time zone;
    RETURN;
  END IF;
  SELECT * INTO team FROM osirus.teams t WHERE t.id = invitation.team_id;
  verdict := CASE
    WHEN EXISTS (SELECT 1 FROM osirus.team_members m
                  WHERE m.user_id = person AND m.team_id = team.id)
      THEN 'already_member'
    WHEN invitation.accepted_at IS NOT NULL THEN 'used'
    WHEN invitation.expires_at <= now() THEN 'expired'
    WHEN EXISTS (SELECT 1 FROM osirus.team_members m WHERE m.user_id = person)
      THEN 'in_other_team'
    WHEN team.state <> 'active' THEN 'inactive'
    WHEN NOT osirus.team_has_free_seat(team.id) THEN 'full'
    ELSE 'open'
  END;
  RETURN QUERY
    SELECT verdict, team.name, invitation.role,
           (SELECT osirus.person_label(u.display_name, u.email)
              FROM osirus.users u WHERE u.id = invitation.invited_by),
           invitation.expires_at;
END;
$function$;

-- Accept an invitation: one code, one person, one seat. Everyone who joins
-- the same team waits on its row, so the count is still true when the seat
-- is taken.
CREATE OR REPLACE FUNCTION osirus.join_team(p_code_hash text)
RETURNS TABLE (outcome text, joined_team uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  person uuid := osirus.current_user_id();
  invitation osirus.team_invitations%ROWTYPE;
  team osirus.teams%ROWTYPE;
  current_team uuid;
BEGIN
  IF person IS NULL THEN
    RAISE EXCEPTION 'a signed-in person is required';
  END IF;
  SELECT * INTO invitation
    FROM osirus.team_invitations i WHERE i.code_hash = p_code_hash;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid;
    RETURN;
  END IF;

  SELECT * INTO team
    FROM osirus.teams t WHERE t.id = invitation.team_id FOR UPDATE;
  -- Read again now that nobody else can use it.
  SELECT * INTO invitation
    FROM osirus.team_invitations i WHERE i.code_hash = p_code_hash FOR UPDATE;
  IF NOT FOUND OR team.id IS NULL THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid;
    RETURN;
  END IF;

  SELECT m.team_id INTO current_team
    FROM osirus.team_members m WHERE m.user_id = person;
  IF current_team = team.id THEN
    RETURN QUERY SELECT 'already_member'::text, team.id;
    RETURN;
  END IF;
  IF invitation.accepted_at IS NOT NULL THEN
    RETURN QUERY SELECT 'used'::text, NULL::uuid;
    RETURN;
  END IF;
  IF invitation.expires_at <= now() THEN
    RETURN QUERY SELECT 'expired'::text, NULL::uuid;
    RETURN;
  END IF;
  IF current_team IS NOT NULL THEN
    RETURN QUERY SELECT 'in_other_team'::text, NULL::uuid;
    RETURN;
  END IF;
  IF team.state <> 'active' THEN
    RETURN QUERY SELECT 'inactive'::text, NULL::uuid;
    RETURN;
  END IF;
  IF NOT osirus.team_has_free_seat(team.id) THEN
    RETURN QUERY SELECT 'full'::text, NULL::uuid;
    RETURN;
  END IF;

  BEGIN
    INSERT INTO osirus.team_members (team_id, user_id, role)
    VALUES (team.id, person, invitation.role);
  EXCEPTION WHEN unique_violation THEN
    -- Joined another team in the same moment.
    RETURN QUERY SELECT 'in_other_team'::text, NULL::uuid;
    RETURN;
  END;
  UPDATE osirus.team_invitations i
     SET accepted_at = now(), accepted_by = person, email = NULL
   WHERE i.id = invitation.id;
  RETURN QUERY SELECT 'joined'::text, team.id;
END;
$function$;

-- Policies and grants for teams, members and invitations ------------------------

ALTER TABLE osirus.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.teams FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS teams_read ON osirus.teams;
CREATE POLICY teams_read ON osirus.teams
  AS PERMISSIVE FOR SELECT TO public
  -- The second half lets the lead read the row back while it is inserted:
  -- the membership is written by the trigger right after it.
  USING (osirus.is_team_member(id) OR owner_id = osirus.current_user_id());
DROP POLICY IF EXISTS teams_insert ON osirus.teams;
CREATE POLICY teams_insert ON osirus.teams
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (owner_id = osirus.current_user_id());
DROP POLICY IF EXISTS teams_update ON osirus.teams;
CREATE POLICY teams_update ON osirus.teams
  AS PERMISSIVE FOR UPDATE TO public
  USING (osirus.is_team_admin(id))
  WITH CHECK (osirus.is_team_admin(id));
-- Only the lead dissolves a team, and never while its subscription can
-- still bill: money must not run on for a team that is gone.
DROP POLICY IF EXISTS teams_delete ON osirus.teams;
CREATE POLICY teams_delete ON osirus.teams
  AS PERMISSIVE FOR DELETE TO public
  USING (owner_id = osirus.current_user_id() AND NOT subscription_live);

ALTER TABLE osirus.team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_members FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_members_read ON osirus.team_members;
CREATE POLICY team_members_read ON osirus.team_members
  AS PERMISSIVE FOR SELECT TO public
  USING (osirus.is_team_member(team_id));
-- An admin sets roles and job titles, a person their own job title (the
-- trigger above refuses a person who changes their own role).
DROP POLICY IF EXISTS team_members_update ON osirus.team_members;
CREATE POLICY team_members_update ON osirus.team_members
  AS PERMISSIVE FOR UPDATE TO public
  USING (osirus.is_team_admin(team_id) OR user_id = osirus.current_user_id())
  WITH CHECK (osirus.is_team_admin(team_id) OR user_id = osirus.current_user_id());
-- An admin removes a member, a member leaves. The lead stays.
DROP POLICY IF EXISTS team_members_delete ON osirus.team_members;
CREATE POLICY team_members_delete ON osirus.team_members
  AS PERMISSIVE FOR DELETE TO public
  USING (
    role <> 'owner'
    AND (osirus.is_team_admin(team_id) OR user_id = osirus.current_user_id())
  );

ALTER TABLE osirus.team_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_invitations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_invitations_read ON osirus.team_invitations;
CREATE POLICY team_invitations_read ON osirus.team_invitations
  AS PERMISSIVE FOR SELECT TO public
  USING (osirus.is_team_admin(team_id));
DROP POLICY IF EXISTS team_invitations_insert ON osirus.team_invitations;
CREATE POLICY team_invitations_insert ON osirus.team_invitations
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (
    osirus.is_team_admin(team_id)
    AND invited_by = osirus.current_user_id()
    AND osirus.team_has_free_seat(team_id)
  );
DROP POLICY IF EXISTS team_invitations_delete ON osirus.team_invitations;
CREATE POLICY team_invitations_delete ON osirus.team_invitations
  AS PERMISSIVE FOR DELETE TO public
  -- A used invitation is kept as it is; the scheduler clears it away later
  -- (lib/privacy/retention.ts).
  USING (
    osirus.is_system()
    OR (osirus.is_team_admin(team_id) AND accepted_at IS NULL)
  );

-- 007 grants every verb on a new table. Taken back here, down to single
-- columns: plan, seats and state are written by the functions above only,
-- a member is added by joining only.
REVOKE ALL ON osirus.teams, osirus.team_members, osirus.team_invitations
  FROM osirus_app;
GRANT SELECT, DELETE ON osirus.teams TO osirus_app;
GRANT INSERT (name, owner_id), UPDATE (name) ON osirus.teams TO osirus_app;
GRANT SELECT, DELETE ON osirus.team_members TO osirus_app;
GRANT UPDATE (role, job_title) ON osirus.team_members TO osirus_app;
GRANT SELECT, INSERT, DELETE ON osirus.team_invitations TO osirus_app;

-- 5. Tasks --------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS osirus.team_tasks (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  title text NOT NULL,
  detail text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT 'open',
  priority text NOT NULL DEFAULT 'normal',
  due_on date,
  -- Whom it belongs to; nobody again once that member has left the team.
  assignee_id uuid,
  created_by uuid,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT team_tasks_pkey PRIMARY KEY (id),
  -- For the tables below: a row about a task is always of the task's team.
  CONSTRAINT team_tasks_team_key UNIQUE (team_id, id),
  CONSTRAINT team_tasks_team_fkey FOREIGN KEY (team_id)
    REFERENCES osirus.teams (id) ON DELETE CASCADE,
  CONSTRAINT team_tasks_assignee_fkey FOREIGN KEY (team_id, assignee_id)
    REFERENCES osirus.team_members (team_id, user_id)
    ON DELETE SET NULL (assignee_id),
  CONSTRAINT team_tasks_created_by_fkey FOREIGN KEY (created_by)
    REFERENCES osirus.users (id) ON DELETE SET NULL,
  CONSTRAINT team_tasks_title_check
    CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  CONSTRAINT team_tasks_detail_check CHECK (char_length(detail) <= 8000),
  CONSTRAINT team_tasks_state_check CHECK (state = ANY (ARRAY[
    'open'::text, 'in_progress'::text, 'blocked'::text, 'done'::text
  ])),
  CONSTRAINT team_tasks_priority_check CHECK (priority = ANY (ARRAY[
    'low'::text, 'normal'::text, 'high'::text, 'urgent'::text
  ]))
);

CREATE INDEX IF NOT EXISTS team_tasks_team_idx
  ON osirus.team_tasks (team_id, state, updated_at DESC);
CREATE INDEX IF NOT EXISTS team_tasks_assignee_idx
  ON osirus.team_tasks (assignee_id) WHERE assignee_id IS NOT NULL;

DROP TRIGGER IF EXISTS team_tasks_touch_updated_at ON osirus.team_tasks;
CREATE TRIGGER team_tasks_touch_updated_at BEFORE UPDATE ON osirus.team_tasks
  FOR EACH ROW EXECUTE FUNCTION osirus.touch_updated_at();

CREATE TABLE IF NOT EXISTS osirus.team_task_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- Several entries can be written in one moment; this keeps their order.
  position bigint GENERATED ALWAYS AS IDENTITY,
  team_id uuid NOT NULL,
  task_id uuid NOT NULL,
  kind text NOT NULL,
  -- person: actor_id did this. ai: the AI did, standing in for actor_id.
  actor_kind text NOT NULL DEFAULT 'person',
  actor_id uuid,
  -- created, assigned, unassigned, handover: whose the task was, and whose
  -- it is now.
  from_user uuid,
  to_user uuid,
  -- state: what it was, and what it is now.
  from_state text,
  to_state text,
  -- edited: what was changed.
  fields text[],
  -- comment, report: the text.
  body text,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT team_task_events_pkey PRIMARY KEY (id),
  CONSTRAINT team_task_events_task_fkey FOREIGN KEY (team_id, task_id)
    REFERENCES osirus.team_tasks (team_id, id) ON DELETE CASCADE,
  CONSTRAINT team_task_events_actor_fkey FOREIGN KEY (actor_id)
    REFERENCES osirus.users (id) ON DELETE SET NULL,
  CONSTRAINT team_task_events_from_fkey FOREIGN KEY (from_user)
    REFERENCES osirus.users (id) ON DELETE SET NULL,
  CONSTRAINT team_task_events_to_fkey FOREIGN KEY (to_user)
    REFERENCES osirus.users (id) ON DELETE SET NULL,
  -- refused: the AI could not, the member's budget was used up.
  -- failed: the AI tried and got nowhere.
  CONSTRAINT team_task_events_kind_check CHECK (kind = ANY (ARRAY[
    'created'::text, 'edited'::text, 'assigned'::text, 'unassigned'::text,
    'state'::text, 'comment'::text, 'report'::text, 'handover'::text,
    'refused'::text, 'failed'::text
  ])),
  CONSTRAINT team_task_events_actor_check CHECK (
    actor_kind = CASE
      WHEN kind = ANY (ARRAY['report'::text, 'handover'::text,
                             'refused'::text, 'failed'::text])
      THEN 'ai' ELSE 'person' END
  ),
  CONSTRAINT team_task_events_body_check CHECK (
    CASE
      WHEN kind = 'comment' THEN char_length(btrim(body)) BETWEEN 1 AND 4000
      WHEN kind = 'report' THEN char_length(btrim(body)) BETWEEN 1 AND 20000
      ELSE body IS NULL
    END IS TRUE
  )
);

CREATE INDEX IF NOT EXISTS team_task_events_task_idx
  ON osirus.team_task_events (task_id, position);

-- Every change to a task leaves its trace here. The system changes a task in
-- one case only: the AI hands it to the colleague an absent member named.
CREATE OR REPLACE FUNCTION osirus.team_task_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  -- Nobody when the change comes from deleting that person's account.
  person uuid := (SELECT u.id FROM osirus.users u
                   WHERE u.id = osirus.current_user_id());
  -- Likewise the former assignee.
  former uuid;
  edited text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO osirus.team_task_events
      (team_id, task_id, kind, actor_id, to_user)
    VALUES (NEW.team_id, NEW.id, 'created', person, NEW.assignee_id);
    RETURN NULL;
  END IF;

  edited := array_remove(ARRAY[
    CASE WHEN NEW.title IS DISTINCT FROM OLD.title THEN 'title' END,
    CASE WHEN NEW.detail IS DISTINCT FROM OLD.detail THEN 'detail' END,
    CASE WHEN NEW.priority IS DISTINCT FROM OLD.priority THEN 'priority' END,
    CASE WHEN NEW.due_on IS DISTINCT FROM OLD.due_on THEN 'due' END
  ], NULL);
  IF cardinality(edited) > 0 THEN
    INSERT INTO osirus.team_task_events
      (team_id, task_id, kind, actor_id, fields)
    VALUES (NEW.team_id, NEW.id, 'edited', person, edited);
  END IF;

  IF NEW.assignee_id IS DISTINCT FROM OLD.assignee_id THEN
    SELECT u.id INTO former FROM osirus.users u WHERE u.id = OLD.assignee_id;
    IF osirus.is_system() AND NEW.assignee_id IS NOT NULL THEN
      INSERT INTO osirus.team_task_events
        (team_id, task_id, kind, actor_kind, actor_id, from_user, to_user)
      VALUES (NEW.team_id, NEW.id, 'handover', 'ai', former, former,
              NEW.assignee_id);
    ELSE
      INSERT INTO osirus.team_task_events
        (team_id, task_id, kind, actor_id, from_user, to_user)
      VALUES (NEW.team_id, NEW.id,
              CASE WHEN NEW.assignee_id IS NULL THEN 'unassigned'
                   ELSE 'assigned' END,
              person, former, NEW.assignee_id);
    END IF;
  END IF;

  IF NEW.state IS DISTINCT FROM OLD.state THEN
    INSERT INTO osirus.team_task_events
      (team_id, task_id, kind, actor_id, from_state, to_state)
    VALUES (NEW.team_id, NEW.id, 'state', person, OLD.state, NEW.state);
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS team_tasks_history ON osirus.team_tasks;
CREATE TRIGGER team_tasks_history AFTER INSERT OR UPDATE ON osirus.team_tasks
  FOR EACH ROW EXECUTE FUNCTION osirus.team_task_changed();

-- A task's history with the names of everyone in it, also of people who have
-- left the team since; a deleted account leaves no name.
CREATE OR REPLACE FUNCTION osirus.team_task_history(p_task uuid)
RETURNS TABLE (
  id uuid,
  kind text,
  actor_kind text,
  actor_id uuid,
  actor_name text,
  from_id uuid,
  from_name text,
  to_id uuid,
  to_name text,
  from_state text,
  to_state text,
  fields text[],
  body text,
  created_at timestamp with time zone
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  SELECT e.id, e.kind, e.actor_kind, e.actor_id,
         osirus.person_label(actor.display_name, actor.email),
         e.from_user, osirus.person_label(giver.display_name, giver.email),
         e.to_user, osirus.person_label(taker.display_name, taker.email),
         e.from_state, e.to_state, e.fields, e.body, e.created_at
    FROM osirus.team_task_events e
    LEFT JOIN osirus.users actor ON actor.id = e.actor_id
    LEFT JOIN osirus.users giver ON giver.id = e.from_user
    LEFT JOIN osirus.users taker ON taker.id = e.to_user
   WHERE e.task_id = p_task AND osirus.is_team_member(e.team_id)
   ORDER BY e.position;
$function$;

ALTER TABLE osirus.team_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_tasks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_tasks_read ON osirus.team_tasks;
CREATE POLICY team_tasks_read ON osirus.team_tasks
  AS PERMISSIVE FOR SELECT TO public
  USING (osirus.is_team_member(team_id));
-- Working on tasks takes a paid seat; reading them stays possible without.
DROP POLICY IF EXISTS team_tasks_insert ON osirus.team_tasks;
CREATE POLICY team_tasks_insert ON osirus.team_tasks
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (
    created_by = osirus.current_user_id()
    AND osirus.holds_team_seat(team_id, osirus.current_user_id())
  );
DROP POLICY IF EXISTS team_tasks_update ON osirus.team_tasks;
CREATE POLICY team_tasks_update ON osirus.team_tasks
  AS PERMISSIVE FOR UPDATE TO public
  USING (osirus.holds_team_seat(team_id, osirus.current_user_id()))
  WITH CHECK (osirus.holds_team_seat(team_id, osirus.current_user_id()));
-- A task goes with its history, so only an admin or whoever created it may
-- delete it.
DROP POLICY IF EXISTS team_tasks_delete ON osirus.team_tasks;
CREATE POLICY team_tasks_delete ON osirus.team_tasks
  AS PERMISSIVE FOR DELETE TO public
  USING (
    osirus.is_team_admin(team_id)
    OR (created_by = osirus.current_user_id() AND osirus.is_team_member(team_id))
  );

ALTER TABLE osirus.team_task_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_task_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_task_events_read ON osirus.team_task_events;
CREATE POLICY team_task_events_read ON osirus.team_task_events
  AS PERMISSIVE FOR SELECT TO public
  USING (osirus.is_team_member(team_id));
-- A person adds comments, in their own name; everything else is written by
-- the functions of this file. Nothing is ever changed or taken out.
DROP POLICY IF EXISTS team_task_events_comment ON osirus.team_task_events;
CREATE POLICY team_task_events_comment ON osirus.team_task_events
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (
    kind = 'comment'
    AND actor_id = osirus.current_user_id()
    AND osirus.holds_team_seat(team_id, osirus.current_user_id())
  );

REVOKE ALL ON osirus.team_tasks, osirus.team_task_events FROM osirus_app;
GRANT SELECT, DELETE ON osirus.team_tasks TO osirus_app;
GRANT INSERT (team_id, title, detail, priority, due_on, assignee_id, created_by)
  ON osirus.team_tasks TO osirus_app;
GRANT UPDATE (title, detail, state, priority, due_on, assignee_id)
  ON osirus.team_tasks TO osirus_app;
GRANT SELECT ON osirus.team_task_events TO osirus_app;
GRANT INSERT (team_id, task_id, kind, actor_id, body)
  ON osirus.team_task_events TO osirus_app;

-- 6. Away, and the AI standing in ------------------------------------------------

-- The functions below lock rows FOR NO KEY UPDATE: that keeps them apart from
-- each other, and does not hold up a row elsewhere that refers to a member, a
-- task or an absence (two colleagues who name each other, for one).

CREATE TABLE IF NOT EXISTS osirus.team_absences (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  user_id uuid NOT NULL,
  -- The last day away, as the calendar in Germany counts it.
  until date NOT NULL,
  -- none: the tasks wait. report: the AI works on each and leaves a report.
  -- handover: it prepares each and gives it to the colleague cover_id.
  cover text NOT NULL,
  cover_id uuid,
  started_at timestamp with time zone NOT NULL DEFAULT now(),
  -- Back earlier, or replaced by a newer absence.
  ended_at timestamp with time zone,
  -- The member has read what was done meanwhile.
  seen_at timestamp with time zone,
  CONSTRAINT team_absences_pkey PRIMARY KEY (id),
  CONSTRAINT team_absences_member_fkey FOREIGN KEY (team_id, user_id)
    REFERENCES osirus.team_members (team_id, user_id) ON DELETE CASCADE,
  -- A colleague who leaves the team no longer takes anything over: the AI's
  -- reports are left on the tasks then.
  CONSTRAINT team_absences_cover_fkey FOREIGN KEY (team_id, cover_id)
    REFERENCES osirus.team_members (team_id, user_id)
    ON DELETE SET NULL (cover_id),
  CONSTRAINT team_absences_cover_check CHECK (cover = ANY (ARRAY[
    'none'::text, 'report'::text, 'handover'::text
  ])),
  CONSTRAINT team_absences_cover_id_check CHECK (
    cover_id IS NULL OR (cover = 'handover' AND cover_id <> user_id)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS team_absences_one_open
  ON osirus.team_absences (user_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS team_absences_team_idx
  ON osirus.team_absences (team_id, started_at DESC);

CREATE TABLE IF NOT EXISTS osirus.team_covers (
  absence_id uuid NOT NULL,
  task_id uuid NOT NULL,
  team_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'waiting',
  attempts smallint NOT NULL DEFAULT 0,
  -- When it may be tried, or tried again.
  due_at timestamp with time zone NOT NULL DEFAULT now(),
  -- The worker that has it; past this time it is taken for dead.
  lease_until timestamp with time zone,
  -- The budget was used up; the task's history says so once.
  refused_at timestamp with time zone,
  finished_at timestamp with time zone,
  CONSTRAINT team_covers_pkey PRIMARY KEY (absence_id, task_id),
  CONSTRAINT team_covers_absence_fkey FOREIGN KEY (absence_id)
    REFERENCES osirus.team_absences (id) ON DELETE CASCADE,
  CONSTRAINT team_covers_task_fkey FOREIGN KEY (team_id, task_id)
    REFERENCES osirus.team_tasks (team_id, id) ON DELETE CASCADE,
  CONSTRAINT team_covers_state_check CHECK (state = ANY (ARRAY[
    'waiting'::text, 'working'::text, 'reported'::text, 'handed_over'::text,
    'failed'::text
  ]))
);

CREATE INDEX IF NOT EXISTS team_covers_task_idx
  ON osirus.team_covers (task_id);

-- Whether an absence is going on right now.
CREATE OR REPLACE FUNCTION osirus.absence_lasts(
  p_until date,
  p_ended timestamp with time zone
)
RETURNS boolean
LANGUAGE sql
STABLE
AS $function$
  SELECT p_ended IS NULL
     AND p_until >= (now() AT TIME ZONE 'Europe/Berlin')::date;
$function$;

-- Say that one is away. A later day alone changes the running absence; a
-- different choice starts a new one, because the tasks are then to be taken
-- up again in the new way.
CREATE OR REPLACE FUNCTION osirus.go_away(
  p_until date,
  p_cover text,
  p_colleague uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  person uuid := osirus.current_user_id();
  today date := (now() AT TIME ZONE 'Europe/Berlin')::date;
  colleague uuid := CASE WHEN p_cover = 'handover' THEN p_colleague END;
  me osirus.team_members%ROWTYPE;
  running osirus.team_absences%ROWTYPE;
BEGIN
  SELECT * INTO me
    FROM osirus.team_members m WHERE m.user_id = person FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 'no_team';
  END IF;
  IF NOT osirus.holds_team_seat(me.team_id, person) THEN
    RETURN 'no_seat';
  END IF;
  IF p_until < today THEN
    RETURN 'past';
  END IF;
  IF p_until > today + 366 THEN
    RETURN 'too_far';
  END IF;
  IF p_cover = 'handover' THEN
    IF colleague IS NULL OR colleague = person
       OR NOT osirus.holds_team_seat(me.team_id, colleague) THEN
      RETURN 'no_colleague';
    END IF;
    IF EXISTS (SELECT 1 FROM osirus.team_absences a
                WHERE a.user_id = colleague
                  AND osirus.absence_lasts(a.until, a.ended_at)) THEN
      RETURN 'colleague_away';
    END IF;
  END IF;

  SELECT * INTO running
    FROM osirus.team_absences a
   WHERE a.user_id = person AND a.ended_at IS NULL
   FOR NO KEY UPDATE;
  IF FOUND AND osirus.absence_lasts(running.until, running.ended_at)
     AND running.cover = p_cover
     AND running.cover_id IS NOT DISTINCT FROM colleague THEN
    UPDATE osirus.team_absences a SET until = p_until WHERE a.id = running.id;
    RETURN 'changed';
  END IF;
  UPDATE osirus.team_absences a SET ended_at = now()
   WHERE a.user_id = person AND a.ended_at IS NULL;
  INSERT INTO osirus.team_absences (team_id, user_id, until, cover, cover_id)
  VALUES (me.team_id, person, p_until, p_cover, colleague);
  RETURN 'away';
END;
$function$;

-- Back again: what the AI has not begun, it does not begin any more.
CREATE OR REPLACE FUNCTION osirus.come_back()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  absence uuid;
BEGIN
  UPDATE osirus.team_absences a SET ended_at = now()
   WHERE a.user_id = osirus.current_user_id() AND a.ended_at IS NULL
   RETURNING a.id INTO absence;
  DELETE FROM osirus.team_covers c
   WHERE c.absence_id = absence AND c.state = 'waiting'
     AND c.refused_at IS NULL;
  RETURN absence IS NOT NULL;
END;
$function$;

-- The absences with a task the AI should take up now: of one member, or of
-- everyone. This is the only place that puts a task in line, on the change
-- that makes it due as well as in the hourly round, so whatever one of them
-- misses the other finds; the primary key keeps it to once.
CREATE OR REPLACE FUNCTION osirus.due_covers(p_member uuid)
RETURNS TABLE (absence uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
BEGIN
  IF NOT osirus.is_system() THEN
    RAISE EXCEPTION 'system caller only';
  END IF;
  INSERT INTO osirus.team_covers (absence_id, task_id, team_id)
  SELECT a.id, t.id, t.team_id
    FROM osirus.team_absences a
    JOIN osirus.team_tasks t
      ON t.team_id = a.team_id AND t.assignee_id = a.user_id
   WHERE (p_member IS NULL OR a.user_id = p_member)
     AND a.cover <> 'none'
     AND osirus.absence_lasts(a.until, a.ended_at)
     AND t.state <> 'done'
  ON CONFLICT DO NOTHING;
  RETURN QUERY
    SELECT a.id
      FROM osirus.team_absences a
     WHERE (p_member IS NULL OR a.user_id = p_member)
       AND osirus.absence_lasts(a.until, a.ended_at)
       AND osirus.holds_team_seat(a.team_id, a.user_id)
       AND EXISTS (
         SELECT 1 FROM osirus.team_covers c
          WHERE c.absence_id = a.id
            AND ((c.state = 'waiting' AND c.due_at <= now())
              OR (c.state = 'working' AND c.lease_until <= now()))
       )
     ORDER BY a.started_at
     LIMIT 5000;
END;
$function$;

-- Take the next task of an absence. Everyone who asks waits on the absence's
-- row, and only one of its tasks is worked on at a time: the calls all run
-- on the same member's budget, which is looked at before each.
CREATE OR REPLACE FUNCTION osirus.claim_cover(p_absence uuid)
RETURNS TABLE (outcome text, task uuid, attempt integer, seconds integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  -- As long as one run of the queue may last, and a minute more.
  lease CONSTANT interval := interval '6 minutes';
  max_attempts CONSTANT integer := 2;
  away osirus.team_absences%ROWTYPE;
  next record;
  busy timestamp with time zone;
BEGIN
  IF NOT osirus.is_system() THEN
    RAISE EXCEPTION 'system caller only';
  END IF;
  SELECT * INTO away
    FROM osirus.team_absences a WHERE a.id = p_absence FOR NO KEY UPDATE;
  IF NOT FOUND
     OR NOT osirus.absence_lasts(away.until, away.ended_at)
     OR NOT osirus.holds_team_seat(away.team_id, away.user_id) THEN
    RETURN QUERY SELECT 'none'::text, NULL::uuid, 0, 0;
    RETURN;
  END IF;

  SELECT max(c.lease_until) INTO busy
    FROM osirus.team_covers c
   WHERE c.absence_id = away.id AND c.state = 'working'
     AND c.lease_until > now();
  IF busy IS NOT NULL THEN
    RETURN QUERY SELECT 'busy'::text, NULL::uuid, 0,
      ceil(extract(epoch FROM busy - now()))::integer;
    RETURN;
  END IF;

  LOOP
    SELECT c.task_id, c.attempts, t.assignee_id, t.state INTO next
      FROM osirus.team_covers c
      JOIN osirus.team_tasks t ON t.id = c.task_id
     WHERE c.absence_id = away.id
       AND c.state = ANY (ARRAY['waiting'::text, 'working'::text])
       AND c.due_at <= now()
     ORDER BY array_position(
                ARRAY['urgent'::text, 'high'::text, 'normal'::text, 'low'::text],
                t.priority),
              t.due_on NULLS LAST, t.created_at, t.id
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'none'::text, NULL::uuid, 0, 0;
      RETURN;
    END IF;
    EXIT WHEN next.assignee_id = away.user_id AND next.state <> 'done';
    -- Given to someone else or finished meanwhile: not to be taken up. Should
    -- it come back to the member, due_covers puts it in line again.
    DELETE FROM osirus.team_covers c
     WHERE c.absence_id = away.id AND c.task_id = next.task_id;
  END LOOP;

  IF next.attempts >= max_attempts THEN
    -- Two workers began and never came back. Held for the one who asks, to
    -- say so in the task's history.
    UPDATE osirus.team_covers c
       SET state = 'working', lease_until = now() + lease
     WHERE c.absence_id = away.id AND c.task_id = next.task_id;
    RETURN QUERY SELECT 'spent'::text, next.task_id, next.attempts::integer, 0;
    RETURN;
  END IF;
  UPDATE osirus.team_covers c
     SET state = 'working', attempts = next.attempts + 1,
         lease_until = now() + lease
   WHERE c.absence_id = away.id AND c.task_id = next.task_id;
  RETURN QUERY SELECT 'claimed'::text, next.task_id, next.attempts + 1, 0;
END;
$function$;

-- How a claimed task went. All of it happens or none: the entry in the
-- task's history, the hand-over and the colleague's notice. A worker whose
-- claim has ended meanwhile writes nothing.
--
-- p_result  report: p_report is the AI's report.
--           refused: the member's budget is used up; again at p_again.
--           failed: given up.
--           again: this attempt failed, another one at p_again.
-- Returns   reported, handed_over, waiting, failed, or lost.
CREATE OR REPLACE FUNCTION osirus.finish_cover(
  p_absence uuid,
  p_task uuid,
  p_attempt integer,
  p_result text,
  p_report text,
  p_again timestamp with time zone,
  p_notice_title text,
  p_notice_body text
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  away osirus.team_absences%ROWTYPE;
  claimed osirus.team_covers%ROWTYPE;
  work osirus.team_tasks%ROWTYPE;
BEGIN
  IF NOT osirus.is_system() THEN
    RAISE EXCEPTION 'system caller only';
  END IF;
  -- The same order as in claim_cover, so the two never wait on each other.
  SELECT * INTO away
    FROM osirus.team_absences a WHERE a.id = p_absence FOR NO KEY UPDATE;
  SELECT * INTO claimed
    FROM osirus.team_covers c
   WHERE c.absence_id = p_absence AND c.task_id = p_task
     AND c.state = 'working' AND c.attempts = p_attempt
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 'lost';
  END IF;
  SELECT * INTO work FROM osirus.team_tasks t WHERE t.id = p_task FOR NO KEY UPDATE;

  IF p_result = 'again' THEN
    UPDATE osirus.team_covers c
       SET state = 'waiting', lease_until = NULL, due_at = p_again
     WHERE c.absence_id = p_absence AND c.task_id = p_task;
    RETURN 'waiting';
  END IF;

  IF p_result = 'report' THEN
    -- Kept even when the member came back or gave the task away while the AI
    -- was writing: the work is done and paid for, and it is about the task.
    INSERT INTO osirus.team_task_events
      (team_id, task_id, kind, actor_kind, actor_id, body)
    VALUES (work.team_id, work.id, 'report', 'ai', away.user_id, p_report);
  ELSIF p_result = 'failed' OR claimed.refused_at IS NULL THEN
    INSERT INTO osirus.team_task_events
      (team_id, task_id, kind, actor_kind, actor_id)
    VALUES (work.team_id, work.id,
            CASE p_result WHEN 'refused' THEN 'refused' ELSE 'failed' END,
            'ai', away.user_id);
  END IF;

  -- With or without a report, the colleague the member named takes over: a
  -- task must not lie still because the AI could not prepare it.
  IF away.cover = 'handover' AND away.cover_id IS NOT NULL
     AND osirus.absence_lasts(away.until, away.ended_at)
     AND work.assignee_id = away.user_id AND work.state <> 'done' THEN
    UPDATE osirus.team_tasks t SET assignee_id = away.cover_id
     WHERE t.id = work.id;
    UPDATE osirus.team_covers c
       SET state = 'handed_over', lease_until = NULL, finished_at = now(),
           refused_at = CASE p_result WHEN 'refused' THEN now()
                                      ELSE c.refused_at END
     WHERE c.absence_id = p_absence AND c.task_id = p_task;
    INSERT INTO osirus.notifications
      (organization_id, workspace_id, user_id, kind, title, body,
       team_task_id, dedupe_key)
    SELECT w.organization_id, w.workspace_id, w.user_id, 'team_task',
           left(p_notice_title, 200), left(p_notice_body, 1000), work.id,
           format('team-task:%s:%s', p_absence, p_task)
      FROM osirus.workspace_memberships w
     WHERE w.user_id = away.cover_id
     ORDER BY w.created_at
     LIMIT 1
    ON CONFLICT (user_id, dedupe_key) DO NOTHING;
    RETURN 'handed_over';
  END IF;

  IF p_result = 'refused' THEN
    -- Not an attempt: nothing was tried.
    UPDATE osirus.team_covers c
       SET state = 'waiting', lease_until = NULL, attempts = 0,
           due_at = p_again, refused_at = COALESCE(c.refused_at, now())
     WHERE c.absence_id = p_absence AND c.task_id = p_task;
    RETURN 'waiting';
  END IF;
  UPDATE osirus.team_covers c
     SET state = CASE p_result WHEN 'report' THEN 'reported' ELSE 'failed' END,
         lease_until = NULL, finished_at = now()
   WHERE c.absence_id = p_absence AND c.task_id = p_task;
  RETURN CASE p_result WHEN 'report' THEN 'reported' ELSE 'failed' END;
END;
$function$;

ALTER TABLE osirus.team_absences ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_absences FORCE ROW LEVEL SECURITY;
-- Colleagues have to know who is away, until when and who takes over.
DROP POLICY IF EXISTS team_absences_read ON osirus.team_absences;
CREATE POLICY team_absences_read ON osirus.team_absences
  AS PERMISSIVE FOR SELECT TO public
  USING (osirus.is_team_member(team_id));
-- Written by the functions above, except that the member has read the reports.
DROP POLICY IF EXISTS team_absences_seen ON osirus.team_absences;
CREATE POLICY team_absences_seen ON osirus.team_absences
  AS PERMISSIVE FOR UPDATE TO public
  USING (user_id = osirus.current_user_id())
  WITH CHECK (user_id = osirus.current_user_id());
-- The scheduler clears old absences away (lib/privacy/retention.ts).
DROP POLICY IF EXISTS team_absences_delete ON osirus.team_absences;
CREATE POLICY team_absences_delete ON osirus.team_absences
  AS PERMISSIVE FOR DELETE TO public
  USING (osirus.is_system());

ALTER TABLE osirus.team_covers ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_covers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_covers_read ON osirus.team_covers;
CREATE POLICY team_covers_read ON osirus.team_covers
  AS PERMISSIVE FOR SELECT TO public
  USING (osirus.is_team_member(team_id));

REVOKE ALL ON osirus.team_absences, osirus.team_covers FROM osirus_app;
GRANT SELECT, DELETE ON osirus.team_absences TO osirus_app;
GRANT UPDATE (seen_at) ON osirus.team_absences TO osirus_app;
GRANT SELECT ON osirus.team_covers TO osirus_app;

-- 7. Inbox: something in a person's team concerns them ------------------------

-- The task an entry is about, so that opening it leads there.
ALTER TABLE osirus.notifications ADD COLUMN IF NOT EXISTS team_task_id uuid;
ALTER TABLE osirus.notifications
  DROP CONSTRAINT IF EXISTS notifications_team_task_fkey;
ALTER TABLE osirus.notifications
  ADD CONSTRAINT notifications_team_task_fkey FOREIGN KEY (team_task_id)
  REFERENCES osirus.team_tasks (id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS notifications_team_task_idx
  ON osirus.notifications (team_task_id) WHERE team_task_id IS NOT NULL;

-- The kinds that exist plus ours, instead of a list written out again: a
-- migration of another feature may have added its own just before this one.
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
      SELECT unnest(ARRAY['team_member', 'team_task'])
    ) k;
  ALTER TABLE osirus.notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
  EXECUTE format(
    'ALTER TABLE osirus.notifications ADD CONSTRAINT notifications_kind_check CHECK (kind = ANY (ARRAY[%s]))',
    kinds
  );
END
$$;

-- 8. Who may call the functions of this file: the application, nobody else ----

REVOKE ALL ON FUNCTION osirus.person_label(text, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.person_label(text, text)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.is_team_member(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.is_team_member(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.is_team_admin(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.is_team_admin(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.holds_team_seat(uuid, uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.holds_team_seat(uuid, uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_has_free_seat(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_has_free_seat(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.refresh_team_plan(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.refresh_team_plan(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_subscription_changed()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_subscription_changed()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_created()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_created()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.open_team_for_operator(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.open_team_for_operator(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.guard_team_member()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.guard_team_member()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_roster(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_roster(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_invitation(text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_invitation(text)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.join_team(text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.join_team(text)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_task_changed()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_task_changed()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_task_history(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_task_history(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.absence_lasts(date, timestamp with time zone)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.absence_lasts(date, timestamp with time zone)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.go_away(date, text, uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.go_away(date, text, uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.come_back()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.come_back()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.due_covers(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.due_covers(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.claim_cover(uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.claim_cover(uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.finish_cover(uuid, uuid, integer, text, text, timestamp with time zone, text, text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.finish_cover(uuid, uuid, integer, text, text, timestamp with time zone, text, text)
  TO osirus_app;
