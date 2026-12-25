-- Customers: the companies and private people a team works with, the deals
-- under way with them, and what has happened so far.
--
-- 1. How names and addresses are compared, for the order of the list, the
--    search and the hint that a customer may be there already. In one place,
--    so a stored name and a typed one are always read the same way.
-- 2. team_customers: a company, or a private customer who stands alone.
-- 3. team_contacts: the people at a company.
-- 4. team_deals: an offer or an order, with its phase and its amount.
-- 5. team_customer_events: the history. People add notes, calls, meetings
--    and e-mails; what changes is written down by the database together with
--    the change. A contact is a real person: whatever is recorded about them
--    goes when they are deleted, and only that a contact was deleted stays.
-- 6. team_tasks: a task can belong to a customer and to one of their deals.
-- 7. import_customers: a whole file or nothing, and each file once.
-- 8. Deleting the account of a team's lead, which failed as soon as they had
--    a task of their own.
--
-- Every row carries its team, and every reference names the team as well: a
-- deal, a contact, a task or a colleague of another team cannot be referred
-- to, whatever a query asks for.

-- 1. Comparing names and addresses --------------------------------------------

-- A text for sorting and searching: small letters, single spaces, no accents,
-- and the German letters written out, so "Müller" is found as "mueller".
CREATE OR REPLACE FUNCTION osirus.text_key(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $function$
  SELECT btrim(regexp_replace(regexp_replace(normalize(
           replace(replace(replace(replace(
             lower(translate(normalize(p_text, NFKC), 'ÄÖÜẞ', 'äöüß')),
             'ä', 'ae'), 'ö', 'oe'), 'ü', 'ue'), 'ß', 'ss'),
         NFKD), '[\u0300-\u036f]', '', 'g'), '\s+', ' ', 'g'));
$function$;

-- A customer's name without its legal form and punctuation: "Müller & Sohn
-- GmbH" and "mueller und sohn" are probably the same. Only ever a hint.
CREATE OR REPLACE FUNCTION osirus.customer_key(p_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $function$
  SELECT COALESCE(
           NULLIF(btrim(regexp_replace(words.words,
             '( (und|co|gmbh|ggmbh|mbh|ag|kg|kgaa|ohg|gbr|ug|haftungsbeschraenkt|e k|ek|e kfm|e v|ev|e g|eg|se|inc|ltd|limited|llc|plc|corp|sarl|sas|srl|bv|b v))+$',
             '')), ''),
           NULLIF(btrim(words.words), ''),
           osirus.text_key(p_name))
    FROM (
      SELECT ' ' || btrim(regexp_replace(
               replace(osirus.text_key(p_name), '&', ' und '),
               '[^[:alnum:]]+', ' ', 'g')) AS words
    ) words;
$function$;

-- "https://www.muster.de/kontakt" is at muster.de.
CREATE OR REPLACE FUNCTION osirus.web_domain(p_website text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $function$
  SELECT NULLIF(regexp_replace(
           regexp_replace(lower(btrim(p_website)), '^[a-z][a-z0-9+.-]*://', ''),
           '^(www\.)?([^/:?#[:space:]]*).*$', '\2'), '');
$function$;

-- The team the caller is in; one at a time (team_members_one_team). A policy
-- that compares a row's team with this asks once per statement, is_team_member
-- once per row: with thousands of customers in a list that is felt.
CREATE OR REPLACE FUNCTION osirus.callers_team()
RETURNS uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  SELECT m.team_id FROM osirus.team_members m
   WHERE m.user_id = osirus.current_user_id();
$function$;

-- 2. Customers ------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS osirus.team_customers (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  -- company: its people are in team_contacts. person: a private customer.
  kind text NOT NULL,
  name text NOT NULL,
  -- What a private customer does; a contact at a company has their own.
  job_title text,
  website text,
  email text,
  phone text,
  city text,
  note text NOT NULL DEFAULT '',
  -- lead: interested, nothing bought yet. former: not a customer any more.
  state text NOT NULL DEFAULT 'lead',
  -- Who looks after them; nobody again once that member has left the team.
  owner_id uuid,
  created_by uuid,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  name_key text COLLATE "C"
    GENERATED ALWAYS AS (osirus.text_key(name)) STORED,
  match_key text COLLATE "C"
    GENERATED ALWAYS AS (osirus.customer_key(name)) STORED,
  domain text COLLATE "C"
    GENERATED ALWAYS AS (osirus.web_domain(website)) STORED,
  CONSTRAINT team_customers_pkey PRIMARY KEY (id),
  -- For the tables below: a row about a customer is always of their team.
  CONSTRAINT team_customers_team_key UNIQUE (team_id, id),
  CONSTRAINT team_customers_team_fkey FOREIGN KEY (team_id)
    REFERENCES osirus.teams (id) ON DELETE CASCADE,
  CONSTRAINT team_customers_owner_fkey FOREIGN KEY (team_id, owner_id)
    REFERENCES osirus.team_members (team_id, user_id)
    ON DELETE SET NULL (owner_id),
  CONSTRAINT team_customers_created_by_fkey FOREIGN KEY (created_by)
    REFERENCES osirus.users (id) ON DELETE SET NULL,
  CONSTRAINT team_customers_kind_check
    CHECK (kind = ANY (ARRAY['company'::text, 'person'::text])),
  CONSTRAINT team_customers_name_check
    CHECK (char_length(btrim(name)) BETWEEN 1 AND 160),
  CONSTRAINT team_customers_job_title_check CHECK (
    job_title IS NULL
    OR (kind = 'person' AND char_length(job_title) BETWEEN 1 AND 80)
  ),
  -- Shown as a link, so nothing but a web address may be stored.
  CONSTRAINT team_customers_website_check CHECK (
    website IS NULL
    OR (kind = 'company' AND website ~ '^https?://[^[:space:]]+$'
        AND char_length(website) <= 300)
  ),
  CONSTRAINT team_customers_email_check CHECK (
    email IS NULL
    OR (email ~ '^[^[:space:]@]+@[^[:space:]@]+$'
        AND char_length(email) <= 254)
  ),
  CONSTRAINT team_customers_phone_check
    CHECK (phone IS NULL OR char_length(phone) BETWEEN 1 AND 60),
  CONSTRAINT team_customers_city_check
    CHECK (city IS NULL OR char_length(city) BETWEEN 1 AND 120),
  CONSTRAINT team_customers_note_check CHECK (char_length(note) <= 4000),
  CONSTRAINT team_customers_state_check CHECK (state = ANY (ARRAY[
    'lead'::text, 'customer'::text, 'former'::text
  ]))
);

-- The list in its order, page by page.
CREATE INDEX IF NOT EXISTS team_customers_name_idx
  ON osirus.team_customers (team_id, name_key, id);
-- Is this one there already?
CREATE INDEX IF NOT EXISTS team_customers_match_idx
  ON osirus.team_customers (team_id, match_key);
CREATE INDEX IF NOT EXISTS team_customers_domain_idx
  ON osirus.team_customers (team_id, domain) WHERE domain IS NOT NULL;
CREATE INDEX IF NOT EXISTS team_customers_owner_idx
  ON osirus.team_customers (owner_id) WHERE owner_id IS NOT NULL;

DROP TRIGGER IF EXISTS team_customers_touch_updated_at ON osirus.team_customers;
CREATE TRIGGER team_customers_touch_updated_at
  BEFORE UPDATE ON osirus.team_customers
  FOR EACH ROW EXECUTE FUNCTION osirus.touch_updated_at();

-- 3. Contacts ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS osirus.team_contacts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  name text NOT NULL,
  job_title text,
  email text,
  phone text,
  note text NOT NULL DEFAULT '',
  created_by uuid,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  name_key text COLLATE "C"
    GENERATED ALWAYS AS (osirus.text_key(name)) STORED,
  CONSTRAINT team_contacts_pkey PRIMARY KEY (id),
  -- For the tables below: whoever names a contact means one at that customer.
  CONSTRAINT team_contacts_customer_key UNIQUE (team_id, customer_id, id),
  CONSTRAINT team_contacts_customer_fkey FOREIGN KEY (team_id, customer_id)
    REFERENCES osirus.team_customers (team_id, id) ON DELETE CASCADE,
  CONSTRAINT team_contacts_created_by_fkey FOREIGN KEY (created_by)
    REFERENCES osirus.users (id) ON DELETE SET NULL,
  CONSTRAINT team_contacts_name_check
    CHECK (char_length(btrim(name)) BETWEEN 1 AND 160),
  CONSTRAINT team_contacts_job_title_check
    CHECK (job_title IS NULL OR char_length(job_title) BETWEEN 1 AND 80),
  CONSTRAINT team_contacts_email_check CHECK (
    email IS NULL
    OR (email ~ '^[^[:space:]@]+@[^[:space:]@]+$'
        AND char_length(email) <= 254)
  ),
  CONSTRAINT team_contacts_phone_check
    CHECK (phone IS NULL OR char_length(phone) BETWEEN 1 AND 60),
  CONSTRAINT team_contacts_note_check CHECK (char_length(note) <= 4000)
);

DROP TRIGGER IF EXISTS team_contacts_touch_updated_at ON osirus.team_contacts;
CREATE TRIGGER team_contacts_touch_updated_at
  BEFORE UPDATE ON osirus.team_contacts
  FOR EACH ROW EXECUTE FUNCTION osirus.touch_updated_at();

-- 4. Deals --------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS osirus.team_deals (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  -- Whom it is about at the company.
  contact_id uuid,
  title text NOT NULL,
  -- In cents, so that sums are exact. Nobody has said yet: null.
  amount_cents bigint,
  phase text NOT NULL DEFAULT 'new',
  -- Written by the trigger below.
  phase_since timestamp with time zone NOT NULL DEFAULT now(),
  lost_reason text,
  owner_id uuid,
  -- The day it is expected to be settled.
  expected_on date,
  created_by uuid,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT team_deals_pkey PRIMARY KEY (id),
  -- For the tables below: whoever names a deal means one of that customer.
  CONSTRAINT team_deals_customer_key UNIQUE (team_id, customer_id, id),
  CONSTRAINT team_deals_customer_fkey FOREIGN KEY (team_id, customer_id)
    REFERENCES osirus.team_customers (team_id, id) ON DELETE CASCADE,
  CONSTRAINT team_deals_contact_fkey
    FOREIGN KEY (team_id, customer_id, contact_id)
    REFERENCES osirus.team_contacts (team_id, customer_id, id)
    ON DELETE SET NULL (contact_id),
  CONSTRAINT team_deals_owner_fkey FOREIGN KEY (team_id, owner_id)
    REFERENCES osirus.team_members (team_id, user_id)
    ON DELETE SET NULL (owner_id),
  CONSTRAINT team_deals_created_by_fkey FOREIGN KEY (created_by)
    REFERENCES osirus.users (id) ON DELETE SET NULL,
  CONSTRAINT team_deals_title_check
    CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  -- Up to a billion euros: thousands of them still add up exactly in the
  -- numbers a browser counts with.
  CONSTRAINT team_deals_amount_check
    CHECK (amount_cents IS NULL OR amount_cents BETWEEN 0 AND 100000000000),
  CONSTRAINT team_deals_phase_check CHECK (phase = ANY (ARRAY[
    'new'::text, 'talking'::text, 'offer'::text, 'won'::text, 'lost'::text
  ])),
  -- A lost deal says why, and no other does.
  CONSTRAINT team_deals_lost_reason_check CHECK (
    CASE
      WHEN phase = 'lost' THEN char_length(btrim(lost_reason)) BETWEEN 1 AND 300
      ELSE lost_reason IS NULL
    END IS TRUE
  )
);

CREATE INDEX IF NOT EXISTS team_deals_phase_idx
  ON osirus.team_deals (team_id, phase);
CREATE INDEX IF NOT EXISTS team_deals_contact_idx
  ON osirus.team_deals (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS team_deals_owner_idx
  ON osirus.team_deals (owner_id) WHERE owner_id IS NOT NULL;

DROP TRIGGER IF EXISTS team_deals_touch_updated_at ON osirus.team_deals;
CREATE TRIGGER team_deals_touch_updated_at BEFORE UPDATE ON osirus.team_deals
  FOR EACH ROW EXECUTE FUNCTION osirus.touch_updated_at();

-- Since when a deal has been in its phase.
CREATE OR REPLACE FUNCTION osirus.team_deal_phase()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.phase IS DISTINCT FROM OLD.phase THEN
    NEW.phase_since := now();
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS team_deals_phase ON osirus.team_deals;
CREATE TRIGGER team_deals_phase BEFORE UPDATE ON osirus.team_deals
  FOR EACH ROW EXECUTE FUNCTION osirus.team_deal_phase();

-- 5. History --------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS osirus.team_customer_events (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- Several entries can be written in one moment; this keeps their order.
  position bigint GENERATED ALWAYS AS IDENTITY,
  team_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  kind text NOT NULL,
  actor_id uuid,
  -- The day of the call or the meeting, which may be written down later.
  happened_on date NOT NULL
    DEFAULT ((now() AT TIME ZONE 'Europe/Berlin')::date),
  -- With whom, or which contact was added.
  contact_id uuid,
  deal_id uuid,
  -- owner, deal_owner: whose it was, and whose it is now.
  from_user uuid,
  to_user uuid,
  -- state, deal_phase: what it was, and what it is now.
  from_value text,
  to_value text,
  -- edited, deal_edited: what was changed.
  fields text[],
  -- What somebody wrote, or why a deal was lost.
  body text,
  -- A note the AI drafted and a person kept.
  from_ai boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT team_customer_events_pkey PRIMARY KEY (id),
  CONSTRAINT team_customer_events_customer_fkey
    FOREIGN KEY (team_id, customer_id)
    REFERENCES osirus.team_customers (team_id, id) ON DELETE CASCADE,
  -- What is recorded about a person goes with them.
  CONSTRAINT team_customer_events_contact_fkey
    FOREIGN KEY (team_id, customer_id, contact_id)
    REFERENCES osirus.team_contacts (team_id, customer_id, id)
    ON DELETE CASCADE,
  CONSTRAINT team_customer_events_deal_fkey
    FOREIGN KEY (team_id, customer_id, deal_id)
    REFERENCES osirus.team_deals (team_id, customer_id, id) ON DELETE CASCADE,
  CONSTRAINT team_customer_events_actor_fkey FOREIGN KEY (actor_id)
    REFERENCES osirus.users (id) ON DELETE SET NULL,
  CONSTRAINT team_customer_events_from_fkey FOREIGN KEY (from_user)
    REFERENCES osirus.users (id) ON DELETE SET NULL,
  CONSTRAINT team_customer_events_to_fkey FOREIGN KEY (to_user)
    REFERENCES osirus.users (id) ON DELETE SET NULL,
  CONSTRAINT team_customer_events_kind_check CHECK (kind = ANY (ARRAY[
    'note'::text, 'call'::text, 'meeting'::text, 'email'::text,
    'created'::text, 'edited'::text, 'state'::text, 'owner'::text,
    'contact_added'::text, 'contact_deleted'::text,
    'deal_created'::text, 'deal_edited'::text, 'deal_phase'::text,
    'deal_owner'::text, 'deal_deleted'::text
  ])),
  CONSTRAINT team_customer_events_body_check CHECK (
    CASE
      WHEN kind = ANY (ARRAY['note'::text, 'call'::text, 'meeting'::text,
                             'email'::text])
      THEN char_length(btrim(body)) BETWEEN 1 AND 8000
      WHEN kind = 'deal_phase' THEN body IS NULL OR to_value = 'lost'
      ELSE body IS NULL
    END IS TRUE
  ),
  CONSTRAINT team_customer_events_ai_check CHECK (NOT from_ai OR kind = 'note')
);

CREATE INDEX IF NOT EXISTS team_customer_events_customer_idx
  ON osirus.team_customer_events
     (customer_id, happened_on DESC, position DESC);
CREATE INDEX IF NOT EXISTS team_customer_events_contact_idx
  ON osirus.team_customer_events (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS team_customer_events_deal_idx
  ON osirus.team_customer_events (deal_id) WHERE deal_id IS NOT NULL;

-- Every change to a customer leaves its trace, as with tasks (050). Nobody
-- is named when the change comes from deleting that person's account.
--
-- The functions below look first whether there is still something to write
-- on. When a team is dissolved, Postgres takes its members out of the deals
-- and deletes the customers in an order of its own, and calls these last.
CREATE OR REPLACE FUNCTION osirus.team_customer_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  person uuid := (SELECT u.id FROM osirus.users u
                   WHERE u.id = osirus.current_user_id());
  former uuid;
  edited text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO osirus.team_customer_events
      (team_id, customer_id, kind, actor_id, to_user)
    VALUES (NEW.team_id, NEW.id, 'created', person, NEW.owner_id);
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM osirus.team_customers k WHERE k.id = NEW.id) THEN
    RETURN NULL;
  END IF;

  edited := array_remove(ARRAY[
    CASE WHEN NEW.name IS DISTINCT FROM OLD.name THEN 'name' END,
    CASE WHEN NEW.job_title IS DISTINCT FROM OLD.job_title THEN 'job' END,
    CASE WHEN NEW.website IS DISTINCT FROM OLD.website THEN 'website' END,
    CASE WHEN NEW.email IS DISTINCT FROM OLD.email THEN 'email' END,
    CASE WHEN NEW.phone IS DISTINCT FROM OLD.phone THEN 'phone' END,
    CASE WHEN NEW.city IS DISTINCT FROM OLD.city THEN 'city' END,
    CASE WHEN NEW.note IS DISTINCT FROM OLD.note THEN 'note' END
  ], NULL);
  IF cardinality(edited) > 0 THEN
    INSERT INTO osirus.team_customer_events
      (team_id, customer_id, kind, actor_id, fields)
    VALUES (NEW.team_id, NEW.id, 'edited', person, edited);
  END IF;

  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    SELECT u.id INTO former FROM osirus.users u WHERE u.id = OLD.owner_id;
    INSERT INTO osirus.team_customer_events
      (team_id, customer_id, kind, actor_id, from_user, to_user)
    VALUES (NEW.team_id, NEW.id, 'owner', person, former, NEW.owner_id);
  END IF;

  IF NEW.state IS DISTINCT FROM OLD.state THEN
    INSERT INTO osirus.team_customer_events
      (team_id, customer_id, kind, actor_id, from_value, to_value)
    VALUES (NEW.team_id, NEW.id, 'state', person, OLD.state, NEW.state);
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS team_customers_history ON osirus.team_customers;
CREATE TRIGGER team_customers_history
  AFTER INSERT OR UPDATE ON osirus.team_customers
  FOR EACH ROW EXECUTE FUNCTION osirus.team_customer_changed();

-- A contact who was added is named through contact_id, never as a copy of
-- the name: the entry goes with them, and what stays says no more than that
-- somebody was deleted.
CREATE OR REPLACE FUNCTION osirus.team_contact_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  person uuid := (SELECT u.id FROM osirus.users u
                   WHERE u.id = osirus.current_user_id());
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO osirus.team_customer_events
      (team_id, customer_id, kind, actor_id, contact_id)
    VALUES (NEW.team_id, NEW.customer_id, 'contact_added', person, NEW.id);
  ELSE
    INSERT INTO osirus.team_customer_events
      (team_id, customer_id, kind, actor_id)
    SELECT k.team_id, k.id, 'contact_deleted', person
      FROM osirus.team_customers k WHERE k.id = OLD.customer_id;
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS team_contacts_history ON osirus.team_contacts;
CREATE TRIGGER team_contacts_history
  AFTER INSERT OR DELETE ON osirus.team_contacts
  FOR EACH ROW EXECUTE FUNCTION osirus.team_contact_changed();

CREATE OR REPLACE FUNCTION osirus.team_deal_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
DECLARE
  person uuid := (SELECT u.id FROM osirus.users u
                   WHERE u.id = osirus.current_user_id());
  former uuid;
  edited text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO osirus.team_customer_events
      (team_id, customer_id, kind, actor_id, deal_id, to_user, to_value)
    VALUES (NEW.team_id, NEW.customer_id, 'deal_created', person, NEW.id,
            NEW.owner_id, NEW.phase);
    RETURN NULL;
  END IF;
  IF TG_OP = 'DELETE' THEN
    INSERT INTO osirus.team_customer_events
      (team_id, customer_id, kind, actor_id)
    SELECT k.team_id, k.id, 'deal_deleted', person
      FROM osirus.team_customers k WHERE k.id = OLD.customer_id;
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM osirus.team_deals d
                   JOIN osirus.team_customers k ON k.id = d.customer_id
                  WHERE d.id = NEW.id) THEN
    RETURN NULL;
  END IF;

  edited := array_remove(ARRAY[
    CASE WHEN NEW.title IS DISTINCT FROM OLD.title THEN 'title' END,
    CASE WHEN NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
         THEN 'amount' END,
    CASE WHEN NEW.expected_on IS DISTINCT FROM OLD.expected_on
         THEN 'expected' END
  ], NULL);
  IF cardinality(edited) > 0 THEN
    INSERT INTO osirus.team_customer_events
      (team_id, customer_id, kind, actor_id, deal_id, fields)
    VALUES (NEW.team_id, NEW.customer_id, 'deal_edited', person, NEW.id,
            edited);
  END IF;

  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
    SELECT u.id INTO former FROM osirus.users u WHERE u.id = OLD.owner_id;
    INSERT INTO osirus.team_customer_events
      (team_id, customer_id, kind, actor_id, deal_id, from_user, to_user)
    VALUES (NEW.team_id, NEW.customer_id, 'deal_owner', person, NEW.id,
            former, NEW.owner_id);
  END IF;

  IF NEW.phase IS DISTINCT FROM OLD.phase THEN
    -- The reason is kept here, too: a deal that is taken up again has none
    -- any more, and the history still says why it had been lost.
    INSERT INTO osirus.team_customer_events
      (team_id, customer_id, kind, actor_id, deal_id, from_value, to_value,
       body)
    VALUES (NEW.team_id, NEW.customer_id, 'deal_phase', person, NEW.id,
            OLD.phase, NEW.phase, NEW.lost_reason);
  END IF;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS team_deals_history ON osirus.team_deals;
CREATE TRIGGER team_deals_history
  AFTER INSERT OR UPDATE OR DELETE ON osirus.team_deals
  FOR EACH ROW EXECUTE FUNCTION osirus.team_deal_changed();

-- A customer's history, latest first, from an entry on (or from the top),
-- with the names of everyone in it: also of people who have left the team
-- since. A deleted account leaves no name.
CREATE OR REPLACE FUNCTION osirus.team_customer_history(
  p_customer uuid,
  p_before_day date,
  p_before_position bigint,
  p_limit integer
)
RETURNS TABLE (
  id uuid,
  entry_position bigint,
  kind text,
  actor_id uuid,
  actor_name text,
  happened_on date,
  contact_id uuid,
  contact_name text,
  deal_id uuid,
  deal_title text,
  from_id uuid,
  from_name text,
  to_id uuid,
  to_name text,
  from_value text,
  to_value text,
  fields text[],
  body text,
  from_ai boolean,
  created_at timestamp with time zone
)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  SELECT e.id, e.position, e.kind, e.actor_id,
         osirus.person_label(actor.display_name, actor.email),
         e.happened_on, e.contact_id, contact.name, e.deal_id, deal.title,
         e.from_user, osirus.person_label(giver.display_name, giver.email),
         e.to_user, osirus.person_label(taker.display_name, taker.email),
         e.from_value, e.to_value, e.fields, e.body, e.from_ai, e.created_at
    FROM osirus.team_customer_events e
    LEFT JOIN osirus.users actor ON actor.id = e.actor_id
    LEFT JOIN osirus.users giver ON giver.id = e.from_user
    LEFT JOIN osirus.users taker ON taker.id = e.to_user
    LEFT JOIN osirus.team_contacts contact ON contact.id = e.contact_id
    LEFT JOIN osirus.team_deals deal ON deal.id = e.deal_id
   WHERE e.customer_id = p_customer
     AND (SELECT osirus.is_team_member(k.team_id)
            FROM osirus.team_customers k WHERE k.id = p_customer)
     AND (p_before_position IS NULL
          OR (e.happened_on, e.position) < (p_before_day, p_before_position))
   ORDER BY e.happened_on DESC, e.position DESC
   LIMIT LEAST(GREATEST(p_limit, 1), 500);
$function$;

-- 6. Tasks about a customer ---------------------------------------------------------------

ALTER TABLE osirus.team_tasks ADD COLUMN IF NOT EXISTS customer_id uuid;
ALTER TABLE osirus.team_tasks ADD COLUMN IF NOT EXISTS deal_id uuid;
ALTER TABLE osirus.team_tasks
  DROP CONSTRAINT IF EXISTS team_tasks_customer_fkey;
-- A task outlives its customer: the work may still have to be finished.
ALTER TABLE osirus.team_tasks
  ADD CONSTRAINT team_tasks_customer_fkey FOREIGN KEY (team_id, customer_id)
  REFERENCES osirus.team_customers (team_id, id)
  ON DELETE SET NULL (customer_id);
ALTER TABLE osirus.team_tasks
  DROP CONSTRAINT IF EXISTS team_tasks_deal_fkey;
ALTER TABLE osirus.team_tasks
  ADD CONSTRAINT team_tasks_deal_fkey
  FOREIGN KEY (team_id, customer_id, deal_id)
  REFERENCES osirus.team_deals (team_id, customer_id, id)
  ON DELETE SET NULL (deal_id);

CREATE INDEX IF NOT EXISTS team_tasks_customer_idx
  ON osirus.team_tasks (customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS team_tasks_deal_idx
  ON osirus.team_tasks (deal_id) WHERE deal_id IS NOT NULL;

-- A deal without its customer would slip past the foreign key above, which
-- looks at rows only that name both.
CREATE OR REPLACE FUNCTION osirus.team_task_customer()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.customer_id IS NULL THEN
    NEW.deal_id := NULL;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS team_tasks_customer ON osirus.team_tasks;
CREATE TRIGGER team_tasks_customer BEFORE INSERT OR UPDATE ON osirus.team_tasks
  FOR EACH ROW EXECUTE FUNCTION osirus.team_task_customer();

-- The history of the task says that it moved, next to the entries that
-- team_task_changed (050) writes.
CREATE OR REPLACE FUNCTION osirus.team_task_customer_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
BEGIN
  INSERT INTO osirus.team_task_events
    (team_id, task_id, kind, actor_id, fields)
  SELECT t.team_id, t.id, 'edited',
         (SELECT u.id FROM osirus.users u
           WHERE u.id = osirus.current_user_id()),
         ARRAY['customer']
    FROM osirus.team_tasks t WHERE t.id = NEW.id;
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS team_tasks_customer_history ON osirus.team_tasks;
-- A deal that is gone is not the task's news: it is in the customer's history.
CREATE TRIGGER team_tasks_customer_history AFTER UPDATE ON osirus.team_tasks
  FOR EACH ROW
  WHEN (NEW.customer_id IS DISTINCT FROM OLD.customer_id
        OR (NEW.deal_id IS NOT NULL
            AND NEW.deal_id IS DISTINCT FROM OLD.deal_id))
  EXECUTE FUNCTION osirus.team_task_customer_changed();

GRANT INSERT (customer_id, deal_id), UPDATE (customer_id, deal_id)
  ON osirus.team_tasks TO osirus_app;

-- 7. Import ---------------------------------------------------------------------------------

-- Which files have been taken in: the browser names each one, and the same
-- name sent twice (a second click, a retry on a bad line) changes nothing.
CREATE TABLE IF NOT EXISTS osirus.team_customer_imports (
  team_id uuid NOT NULL,
  key uuid NOT NULL,
  created_by uuid,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  -- What it did: new customers, contacts, and customers that were there
  -- already and got something added.
  customers integer NOT NULL,
  contacts integer NOT NULL,
  completed integer NOT NULL,
  CONSTRAINT team_customer_imports_pkey PRIMARY KEY (team_id, key),
  CONSTRAINT team_customer_imports_team_fkey FOREIGN KEY (team_id)
    REFERENCES osirus.teams (id) ON DELETE CASCADE,
  CONSTRAINT team_customer_imports_created_by_fkey FOREIGN KEY (created_by)
    REFERENCES osirus.users (id) ON DELETE SET NULL
);

-- Take in a list of customers with their contacts. It runs as the person who
-- asks, so every row passes the policies below, and as one statement: either
-- all of it is there afterwards or none.
--
-- A customer who is there already is not created again: the same name, and
-- nothing that speaks against it (another town, another website, another
-- address). They get what they lack; nothing they have is overwritten.
--
-- p_customers  [{kind, name, job_title, website, email, phone, city, note,
--                state, contacts: [{name, job_title, email, phone, note}]}]
CREATE OR REPLACE FUNCTION osirus.import_customers(
  p_key uuid,
  p_owner uuid,
  p_customers jsonb
)
RETURNS TABLE (
  outcome text,
  customers integer,
  contacts integer,
  completed integer
)
LANGUAGE plpgsql
SET search_path TO 'osirus', 'pg_catalog'
-- Otherwise the way to look a customer up is chosen at the first line and
-- kept. Where there are none yet, any way seems as good as the next, and each
-- of two thousand lines would go through all that were added before it.
SET plan_cache_mode TO force_custom_plan
AS $function$
DECLARE
  person uuid := osirus.current_user_id();
  team uuid := osirus.callers_team();
  earlier osirus.team_customer_imports%ROWTYPE;
  line record;
  contact record;
  known osirus.team_customers%ROWTYPE;
  colleague osirus.team_contacts%ROWTYPE;
  added boolean;
  new_customers integer := 0;
  new_contacts integer := 0;
  filled integer := 0;
BEGIN
  IF team IS NULL OR NOT osirus.is_team_admin(team)
     OR NOT osirus.holds_team_seat(team, person) THEN
    RAISE EXCEPTION 'only an admin on a seat imports customers'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- One import of a team at a time: two files with the same company in them
  -- must not both find it missing.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('team_customer_import:' || team::text, 0));
  SELECT * INTO earlier FROM osirus.team_customer_imports i
   WHERE i.team_id = team AND i.key = p_key;
  IF FOUND THEN
    RETURN QUERY SELECT 'already'::text, earlier.customers, earlier.contacts,
                        earlier.completed;
    RETURN;
  END IF;

  FOR line IN
    SELECT r.*
      FROM jsonb_array_elements(p_customers) WITH ORDINALITY entry (value, n)
      CROSS JOIN LATERAL jsonb_to_record(entry.value) AS r (
        kind text, name text, job_title text, website text, email text,
        phone text, city text, note text, state text, contacts jsonb)
     ORDER BY entry.n
  LOOP
    added := false;
    SELECT k.* INTO known
      FROM osirus.team_customers k
     WHERE k.team_id = team
       AND k.name_key = osirus.text_key(line.name)
       AND k.kind = line.kind
       AND (k.city IS NULL OR line.city IS NULL
            OR osirus.text_key(k.city) = osirus.text_key(line.city))
       AND (k.domain IS NULL OR line.website IS NULL
            OR k.domain = osirus.web_domain(line.website))
       -- A company may be reached at several addresses, a person is told
       -- apart by theirs.
       AND (k.kind = 'company' OR k.email IS NULL OR line.email IS NULL
            OR lower(k.email) = lower(line.email))
     ORDER BY (k.city IS NOT NULL AND line.city IS NOT NULL) DESC,
              k.created_at, k.id
     LIMIT 1;

    IF NOT FOUND THEN
      INSERT INTO osirus.team_customers
        (team_id, kind, name, job_title, website, email, phone, city, note,
         state, owner_id, created_by)
      VALUES (team, line.kind, line.name, line.job_title, line.website,
              line.email, line.phone, line.city, COALESCE(line.note, ''),
              COALESCE(line.state, 'lead'), p_owner, person)
      RETURNING * INTO known;
      new_customers := new_customers + 1;
    ELSIF (known.job_title IS NULL AND line.job_title IS NOT NULL)
       OR (known.website IS NULL AND line.website IS NOT NULL)
       OR (known.email IS NULL AND line.email IS NOT NULL)
       OR (known.phone IS NULL AND line.phone IS NOT NULL)
       OR (known.city IS NULL AND line.city IS NOT NULL)
       OR (known.note = '' AND COALESCE(line.note, '') <> '') THEN
      UPDATE osirus.team_customers k
         SET job_title = COALESCE(k.job_title, line.job_title),
             website = COALESCE(k.website, line.website),
             email = COALESCE(k.email, line.email),
             phone = COALESCE(k.phone, line.phone),
             city = COALESCE(k.city, line.city),
             note = COALESCE(NULLIF(k.note, ''), line.note, '')
       WHERE k.id = known.id;
      added := true;
    END IF;

    FOR contact IN
      SELECT r.*
        FROM jsonb_array_elements(COALESCE(line.contacts, '[]'::jsonb))
             WITH ORDINALITY entry (value, n)
        CROSS JOIN LATERAL jsonb_to_record(entry.value) AS r (
          name text, job_title text, email text, phone text, note text)
       ORDER BY entry.n
    LOOP
      SELECT c.* INTO colleague
        FROM osirus.team_contacts c
       WHERE c.team_id = team AND c.customer_id = known.id
         AND c.name_key = osirus.text_key(contact.name)
         AND (c.email IS NULL OR contact.email IS NULL
              OR lower(c.email) = lower(contact.email))
       ORDER BY (c.email IS NOT NULL AND contact.email IS NOT NULL) DESC,
                c.created_at, c.id
       LIMIT 1;
      IF NOT FOUND THEN
        INSERT INTO osirus.team_contacts
          (team_id, customer_id, name, job_title, email, phone, note,
           created_by)
        VALUES (team, known.id, contact.name, contact.job_title,
                contact.email, contact.phone, COALESCE(contact.note, ''),
                person);
        new_contacts := new_contacts + 1;
      ELSIF (colleague.job_title IS NULL AND contact.job_title IS NOT NULL)
         OR (colleague.email IS NULL AND contact.email IS NOT NULL)
         OR (colleague.phone IS NULL AND contact.phone IS NOT NULL)
         OR (colleague.note = '' AND COALESCE(contact.note, '') <> '') THEN
        UPDATE osirus.team_contacts c
           SET job_title = COALESCE(c.job_title, contact.job_title),
               email = COALESCE(c.email, contact.email),
               phone = COALESCE(c.phone, contact.phone),
               note = COALESCE(NULLIF(c.note, ''), contact.note, '')
         WHERE c.id = colleague.id;
        added := true;
      END IF;
    END LOOP;
    IF added THEN
      filled := filled + 1;
    END IF;
  END LOOP;

  INSERT INTO osirus.team_customer_imports
    (team_id, key, created_by, customers, contacts, completed)
  VALUES (team, p_key, person, new_customers, new_contacts, filled);
  RETURN QUERY SELECT 'imported'::text, new_customers, new_contacts, filled;
END;
$function$;

-- 8. A team goes before the person who leads it --------------------------------------------------

-- Deleting an account empties every column that names the person, one after
-- the other, while its team is being taken down as well. A history entry
-- that names them twice (whoever creates a task for themselves is in it as
-- the one who created and as the one who got it) is then changed twice in
-- one go, and Postgres looks for its task again, which may be gone already:
-- the whole deletion failed. With the team deleted first, nothing of it is
-- left by then.
CREATE OR REPLACE FUNCTION osirus.delete_team_of_lead()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
BEGIN
  DELETE FROM osirus.teams t WHERE t.owner_id = OLD.id;
  RETURN OLD;
END;
$function$;

DROP TRIGGER IF EXISTS users_team ON osirus.users;
CREATE TRIGGER users_team BEFORE DELETE ON osirus.users
  FOR EACH ROW EXECUTE FUNCTION osirus.delete_team_of_lead();

-- 9. Policies and grants ---------------------------------------------------------------------

-- Who may delete a customer, a contact or a deal: an admin, and whoever
-- created it for as long as nobody else has worked on it. A customer takes
-- along what the whole team has written down, and that is not for a single
-- member to throw away. Never tied to a seat: somebody who asks to be
-- forgotten must not have to wait for a payment.
CREATE OR REPLACE FUNCTION osirus.may_delete_customer_data(
  p_team uuid,
  p_created_by uuid,
  p_customer uuid,
  p_contact uuid,
  p_deal uuid
)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'osirus', 'pg_catalog'
AS $function$
  SELECT osirus.is_team_admin(p_team) OR (
    p_created_by = osirus.current_user_id()
    AND osirus.is_team_member(p_team)
    AND NOT EXISTS (
      SELECT 1 FROM osirus.team_customer_events e
       WHERE (e.customer_id = p_customer OR e.contact_id = p_contact
              OR e.deal_id = p_deal)
         AND e.actor_id IS DISTINCT FROM osirus.current_user_id()
    )
  );
$function$;

ALTER TABLE osirus.team_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_customers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_customers_read ON osirus.team_customers;
CREATE POLICY team_customers_read ON osirus.team_customers
  AS PERMISSIVE FOR SELECT TO public
  USING (team_id = (SELECT osirus.callers_team())
         OR (SELECT osirus.is_system()));
-- Working on customers takes a paid seat; reading them stays possible without.
DROP POLICY IF EXISTS team_customers_insert ON osirus.team_customers;
CREATE POLICY team_customers_insert ON osirus.team_customers
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (
    created_by = osirus.current_user_id()
    AND osirus.holds_team_seat(team_id, osirus.current_user_id())
  );
DROP POLICY IF EXISTS team_customers_update ON osirus.team_customers;
CREATE POLICY team_customers_update ON osirus.team_customers
  AS PERMISSIVE FOR UPDATE TO public
  USING (osirus.holds_team_seat(team_id, osirus.current_user_id()))
  WITH CHECK (osirus.holds_team_seat(team_id, osirus.current_user_id()));
DROP POLICY IF EXISTS team_customers_delete ON osirus.team_customers;
CREATE POLICY team_customers_delete ON osirus.team_customers
  AS PERMISSIVE FOR DELETE TO public
  USING (osirus.may_delete_customer_data(team_id, created_by, id, NULL, NULL));

ALTER TABLE osirus.team_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_contacts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_contacts_read ON osirus.team_contacts;
CREATE POLICY team_contacts_read ON osirus.team_contacts
  AS PERMISSIVE FOR SELECT TO public
  USING (team_id = (SELECT osirus.callers_team())
         OR (SELECT osirus.is_system()));
DROP POLICY IF EXISTS team_contacts_insert ON osirus.team_contacts;
CREATE POLICY team_contacts_insert ON osirus.team_contacts
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (
    created_by = osirus.current_user_id()
    AND osirus.holds_team_seat(team_id, osirus.current_user_id())
  );
DROP POLICY IF EXISTS team_contacts_update ON osirus.team_contacts;
CREATE POLICY team_contacts_update ON osirus.team_contacts
  AS PERMISSIVE FOR UPDATE TO public
  USING (osirus.holds_team_seat(team_id, osirus.current_user_id()))
  WITH CHECK (osirus.holds_team_seat(team_id, osirus.current_user_id()));
DROP POLICY IF EXISTS team_contacts_delete ON osirus.team_contacts;
CREATE POLICY team_contacts_delete ON osirus.team_contacts
  AS PERMISSIVE FOR DELETE TO public
  USING (osirus.may_delete_customer_data(team_id, created_by, NULL, id, NULL));

ALTER TABLE osirus.team_deals ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_deals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_deals_read ON osirus.team_deals;
CREATE POLICY team_deals_read ON osirus.team_deals
  AS PERMISSIVE FOR SELECT TO public
  USING (team_id = (SELECT osirus.callers_team())
         OR (SELECT osirus.is_system()));
DROP POLICY IF EXISTS team_deals_insert ON osirus.team_deals;
CREATE POLICY team_deals_insert ON osirus.team_deals
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (
    created_by = osirus.current_user_id()
    AND osirus.holds_team_seat(team_id, osirus.current_user_id())
  );
DROP POLICY IF EXISTS team_deals_update ON osirus.team_deals;
CREATE POLICY team_deals_update ON osirus.team_deals
  AS PERMISSIVE FOR UPDATE TO public
  USING (osirus.holds_team_seat(team_id, osirus.current_user_id()))
  WITH CHECK (osirus.holds_team_seat(team_id, osirus.current_user_id()));
DROP POLICY IF EXISTS team_deals_delete ON osirus.team_deals;
CREATE POLICY team_deals_delete ON osirus.team_deals
  AS PERMISSIVE FOR DELETE TO public
  USING (osirus.may_delete_customer_data(team_id, created_by, NULL, NULL, id));

ALTER TABLE osirus.team_customer_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_customer_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_customer_events_read ON osirus.team_customer_events;
CREATE POLICY team_customer_events_read ON osirus.team_customer_events
  AS PERMISSIVE FOR SELECT TO public
  USING (team_id = (SELECT osirus.callers_team())
         OR (SELECT osirus.is_system()));
-- A person writes down what happened, in their own name; everything else is
-- written by the functions of this file.
DROP POLICY IF EXISTS team_customer_events_write ON osirus.team_customer_events;
CREATE POLICY team_customer_events_write ON osirus.team_customer_events
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (
    kind = ANY (ARRAY['note'::text, 'call'::text, 'meeting'::text,
                      'email'::text])
    AND actor_id = osirus.current_user_id()
    AND osirus.holds_team_seat(team_id, osirus.current_user_id())
  );
-- Unlike a comment on a task, such an entry can be taken out again: it is
-- about people outside the team. What the database wrote down stays.
DROP POLICY IF EXISTS team_customer_events_delete ON osirus.team_customer_events;
CREATE POLICY team_customer_events_delete ON osirus.team_customer_events
  AS PERMISSIVE FOR DELETE TO public
  USING (
    kind = ANY (ARRAY['note'::text, 'call'::text, 'meeting'::text,
                      'email'::text])
    AND (osirus.is_team_admin(team_id)
         OR (actor_id = osirus.current_user_id()
             AND osirus.is_team_member(team_id)))
  );

ALTER TABLE osirus.team_customer_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE osirus.team_customer_imports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS team_customer_imports_read ON osirus.team_customer_imports;
CREATE POLICY team_customer_imports_read ON osirus.team_customer_imports
  AS PERMISSIVE FOR SELECT TO public
  USING (osirus.is_team_admin(team_id));
DROP POLICY IF EXISTS team_customer_imports_insert ON osirus.team_customer_imports;
CREATE POLICY team_customer_imports_insert ON osirus.team_customer_imports
  AS PERMISSIVE FOR INSERT TO public
  WITH CHECK (
    created_by = osirus.current_user_id()
    AND osirus.is_team_admin(team_id)
    AND osirus.holds_team_seat(team_id, osirus.current_user_id())
  );

-- 007 grants every verb on a new table. Taken back here, down to single
-- columns: a customer stays a company or a person, a contact and a deal stay
-- with their customer, and the history is added to, never rewritten.
REVOKE ALL ON osirus.team_customers, osirus.team_contacts, osirus.team_deals,
  osirus.team_customer_events, osirus.team_customer_imports
  FROM osirus_app;
GRANT SELECT, DELETE ON osirus.team_customers TO osirus_app;
GRANT INSERT (team_id, kind, name, job_title, website, email, phone, city,
              note, state, owner_id, created_by)
  ON osirus.team_customers TO osirus_app;
GRANT UPDATE (name, job_title, website, email, phone, city, note, state,
              owner_id)
  ON osirus.team_customers TO osirus_app;
GRANT SELECT, DELETE ON osirus.team_contacts TO osirus_app;
GRANT INSERT (team_id, customer_id, name, job_title, email, phone, note,
              created_by)
  ON osirus.team_contacts TO osirus_app;
GRANT UPDATE (name, job_title, email, phone, note)
  ON osirus.team_contacts TO osirus_app;
GRANT SELECT, DELETE ON osirus.team_deals TO osirus_app;
GRANT INSERT (team_id, customer_id, contact_id, title, amount_cents, phase,
              lost_reason, owner_id, expected_on, created_by)
  ON osirus.team_deals TO osirus_app;
GRANT UPDATE (contact_id, title, amount_cents, phase, lost_reason, owner_id,
              expected_on)
  ON osirus.team_deals TO osirus_app;
GRANT SELECT, DELETE ON osirus.team_customer_events TO osirus_app;
GRANT INSERT (team_id, customer_id, kind, actor_id, happened_on, contact_id,
              body, from_ai)
  ON osirus.team_customer_events TO osirus_app;
GRANT SELECT ON osirus.team_customer_imports TO osirus_app;
GRANT INSERT (team_id, key, created_by, customers, contacts, completed)
  ON osirus.team_customer_imports TO osirus_app;

-- 10. Who may call the functions of this file: the application, nobody else ----

REVOKE ALL ON FUNCTION osirus.text_key(text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.text_key(text)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.customer_key(text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.customer_key(text)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.web_domain(text)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.web_domain(text)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.callers_team()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.callers_team()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_deal_phase()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_deal_phase()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_customer_changed()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_customer_changed()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_contact_changed()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_contact_changed()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_deal_changed()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_deal_changed()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_customer_history(uuid, date, bigint, integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_customer_history(uuid, date, bigint, integer)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_task_customer()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_task_customer()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.team_task_customer_changed()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.team_task_customer_changed()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.delete_team_of_lead()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.delete_team_of_lead()
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.may_delete_customer_data(uuid, uuid, uuid, uuid, uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.may_delete_customer_data(uuid, uuid, uuid, uuid, uuid)
  TO osirus_app;
REVOKE ALL ON FUNCTION osirus.import_customers(uuid, uuid, jsonb)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION osirus.import_customers(uuid, uuid, jsonb)
  TO osirus_app;
