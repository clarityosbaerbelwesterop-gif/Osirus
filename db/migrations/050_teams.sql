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
         COALESCE(NULLIF(btrim(u.display_name), ''),
                  NULLIF(split_part(COALESCE(u.email, ''), '@', 1), '')),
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
           (SELECT COALESCE(NULLIF(btrim(u.display_name), ''),
                            NULLIF(split_part(COALESCE(u.email, ''), '@', 1), ''))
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

-- Policies and grants ---------------------------------------------------------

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

REVOKE ALL ON FUNCTION osirus.is_team_member(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.is_team_member(uuid) TO osirus_app;
REVOKE ALL ON FUNCTION osirus.is_team_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.is_team_admin(uuid) TO osirus_app;
REVOKE ALL ON FUNCTION osirus.holds_team_seat(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.holds_team_seat(uuid, uuid) TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_has_free_seat(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_has_free_seat(uuid) TO osirus_app;
REVOKE ALL ON FUNCTION osirus.refresh_team_plan(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.refresh_team_plan(uuid) TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_subscription_changed() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_subscription_changed() TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_created() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_created() TO osirus_app;
REVOKE ALL ON FUNCTION osirus.open_team_for_operator(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.open_team_for_operator(uuid) TO osirus_app;
REVOKE ALL ON FUNCTION osirus.guard_team_member() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.guard_team_member() TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_roster(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_roster(uuid) TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_invitation(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_invitation(text) TO osirus_app;
REVOKE ALL ON FUNCTION osirus.join_team(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.join_team(text) TO osirus_app;

-- 5. Inbox: something in a person's team concerns them ------------------------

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
