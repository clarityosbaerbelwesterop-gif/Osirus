import "server-only";
import { randomUUID } from "node:crypto";
import type { ProductIdentity } from "../auth/bootstrap";
import { queryAs } from "../db/client";
import type { HandoverReason } from "./action";
import { DEMO_EVERY_HOURS, type LiveLimits } from "./limits";
import type { Deal } from "./plan";
import type {
  ApprovalCard,
  EndReason,
  LiveState,
  LiveView,
  PendingView,
} from "./view";
import { endSentence } from "./words";

// The session as the database knows it. Every statement here is one atomic
// step: it says under which conditions it counts, and an empty answer means
// that something else came first (a word of the person, a limit, the end).

/** What waits for the person, with the action it stands for. */
export type Pending =
  | {
      id: string;
      type: "approval";
      card: ApprovalCard;
      deal: Deal;
      /** Questions of the page that are answered with yes. */
      accept?: string[];
    }
  | { id: string; type: "question"; text: string; retry?: boolean }
  | { id: string; type: "handover"; reason: HandoverReason; text: string };

/** The same action once allowed. */
export type Approved = { id: string; deal: Deal; accept?: string[] };

/**
 * text: for the person. note: for the model, about what happened; what the
 * person said themselves is the only kind of note "by" the person.
 */
export type LogEntry = {
  by: "osirus" | "person";
  text?: string;
  note?: string;
};

export type LiveRow = {
  id: string;
  goal: string;
  plan: string;
  demo: boolean;
  width: number;
  height: number;
  max_steps: number;
  max_minutes: number;
  max_cost_usd: number;
  steps: number;
  cost_usd: number;
  control: "osirus" | "person";
  personal: boolean;
  revision: number;
  lease: string | null;
  machine: "none" | "starting" | "ready";
  machine_until: string | Date | null;
  pending: Pending | null;
  approved: Approved | null;
  log: LogEntry[];
  result: string | null;
  result_url: string | null;
  started_at: string | Date | null;
  ends_at: string | Date | null;
  ended_at: string | Date | null;
  end_reason: EndReason | null;
};

const COLUMNS = `id::text, goal, plan, demo, width, height, max_steps, max_minutes,
  max_cost_usd::float8, steps, cost_usd::float8, control, personal, revision,
  lease::text, machine, machine_until, pending, approved, log, result, result_url,
  started_at, ends_at, ended_at, end_reason`;

export const LOG_LENGTH = 90;
const SHOWN_LINES = 40;
/** Adds entries to the log and lets the oldest go. */
const logged = (param: string) => `log = (
  select coalesce(jsonb_agg(entry order by place), '[]'::jsonb)
    from (select entry, place
            from jsonb_array_elements(log || ${param}::jsonb)
                 with ordinality as line(entry, place)
           order by place desc limit ${LOG_LENGTH}) kept)`;

const entries = (...lines: LogEntry[]) => JSON.stringify(lines);

const one = async (
  identity: Pick<ProductIdentity, "userId">,
  sql: string,
  params: unknown[],
) =>
  (
    await queryAs<LiveRow>(identity.userId, sql, [identity.userId, ...params])
  )[0] ?? null;

/** What an open session of this person must fulfil: $1 the person, $2 the session. */
const MINE = "user_id = $1::uuid and id = $2::uuid and ended_at is null";
/** A step of Osirus counts only for the stream that holds the session, and only
    while the person has said nothing since. $3 lease, $4 revision. */
const STANDS = `${MINE} and lease = $3::uuid and revision = $4
  and control = 'osirus' and pending is null and result is null
  and (ends_at is null or ends_at > now())`;

type Holder = { id: string; lease: string; revision: number };
const held = ({ id, lease, revision }: Holder) => [id, lease, revision];

// ------------------------------------------------------------ begin and end

/**
 * Ends what is over without anybody having seen it: the time was up, or the
 * computer is long gone. Returns the ids, so their machines can be removed.
 */
export async function closeStale(identity: ProductIdentity) {
  const rows = await queryAs<{ id: string }>(
    identity.userId,
    `update osirus.live_sessions
        set ended_at = now(), pending = null, approved = null,
            end_reason = case when ends_at < now() then 'time'
                              when machine = 'starting' then 'failed'
                              else 'idle' end
      where user_id = $1::uuid and ended_at is null
        and (ends_at < now() - interval '20 seconds'
             or machine_until < now() - interval '30 seconds'
             or (machine = 'starting' and machine_at < now() - interval '4 minutes')
             or (machine = 'none' and created_at < now() - interval '10 minutes'))
      returning id::text`,
    [identity.userId],
  );
  return rows.map((row) => row.id);
}

export type NewSession = {
  goal: string;
  plan: string;
  limits: LiveLimits;
  width: number;
  height: number;
};

/** Three tries a day, so a start that fails does not use up the demo. */
const DEMO_TRIES = 3;

/**
 * A new session, or null: another one is open, or the demo of the last day
 * is used. Which of the two is decided by demoAgainAt.
 */
export async function createSession(
  identity: ProductIdentity,
  input: NewSession,
): Promise<LiveRow | null> {
  const { limits } = input;
  return one(
    identity,
    `insert into osirus.live_sessions
       (user_id, organization_id, workspace_id, goal, plan, demo, width, height,
        max_steps, max_minutes, max_cost_usd)
     select $1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11
      where not $6::boolean or not exists (
        select 1 from osirus.live_sessions
         where user_id = $1::uuid and demo
           and created_at > now() - make_interval(hours => ${DEMO_EVERY_HOURS})
        having count(*) >= ${DEMO_TRIES} or count(started_at) > 0)
     on conflict (user_id) where ended_at is null do nothing
     returning ${COLUMNS}`,
    [
      identity.organizationId,
      identity.workspaceId,
      input.goal,
      input.plan,
      limits.demo,
      input.width,
      input.height,
      limits.steps,
      limits.minutes,
      limits.costUsd,
    ],
  );
}

/** When the next free demo can start; null when it can start now. */
export async function demoAgainAt(
  identity: ProductIdentity,
): Promise<Date | null> {
  const rows = await queryAs<{ again: string | Date | null }>(
    identity.userId,
    `select case when count(started_at) > 0 or count(*) >= ${DEMO_TRIES}
                 then coalesce(max(started_at), min(created_at))
                      + make_interval(hours => ${DEMO_EVERY_HOURS})
            end as again
       from osirus.live_sessions
      where user_id = $1::uuid and demo
        and created_at > now() - make_interval(hours => ${DEMO_EVERY_HOURS})`,
    [identity.userId],
  );
  const again = rows[0]?.again;
  return again ? new Date(again) : null;
}

export const openSession = (identity: ProductIdentity) =>
  one(
    identity,
    `select ${COLUMNS} from osirus.live_sessions
      where user_id = $1::uuid and ended_at is null`,
    [],
  );

export const loadSession = (identity: ProductIdentity, id: string) =>
  one(
    identity,
    `select ${COLUMNS} from osirus.live_sessions
      where user_id = $1::uuid and id = $2::uuid`,
    [id],
  );

/** Ends the session once. Whoever gets the row removes the machine. */
export const endSession = (
  identity: ProductIdentity,
  id: string,
  reason: EndReason,
) =>
  one(
    identity,
    `update osirus.live_sessions
        set ended_at = now(), end_reason = $3, pending = null, approved = null,
            revision = revision + 1
      where ${MINE}
      returning ${COLUMNS}`,
    [id, reason],
  );

// ------------------------------------------------------ the stream's own part

/** The newest stream holds the session; an older one notices and leaves. */
export async function takeLease(identity: ProductIdentity, id: string) {
  const lease = randomUUID();
  const row = await one(
    identity,
    `update osirus.live_sessions set lease = $3::uuid
      where ${MINE} returning ${COLUMNS}`,
    [id, lease],
  );
  return row ? { row, lease } : null;
}

/** Whether this caller is the one that starts the computer. */
export const claimStart = async (identity: ProductIdentity, id: string) =>
  Boolean(
    await one(
      identity,
      `update osirus.live_sessions set machine = 'starting', machine_at = now()
        where ${MINE} and machine = 'none' returning ${COLUMNS}`,
      [id],
    ),
  );

/** From here the time counts. Null: the person has stopped it meanwhile. */
export const machineReady = (
  identity: ProductIdentity,
  id: string,
  until: Date,
) =>
  one(
    identity,
    `update osirus.live_sessions
        set machine = 'ready', machine_until = $3::timestamptz,
            started_at = now(),
            ends_at = now() + make_interval(mins => max_minutes)
      where ${MINE} and machine = 'starting'
      returning ${COLUMNS}`,
    [id, until.toISOString()],
  );

export const machineStays = (
  identity: ProductIdentity,
  id: string,
  until: Date,
) =>
  one(
    identity,
    `update osirus.live_sessions set machine_until = $3::timestamptz
      where ${MINE} returning ${COLUMNS}`,
    [id, until.toISOString()],
  );

/** One more decision of the model. Null: a limit, or the person came first. */
export const beginStep = (
  identity: ProductIdentity,
  holder: Holder,
  notes: LogEntry[],
) =>
  one(
    identity,
    `update osirus.live_sessions
        set steps = steps + 1, ${logged("$5")}
      where ${STANDS} and approved is null
        and steps < max_steps and cost_usd < max_cost_usd
      returning ${COLUMNS}`,
    [...held(holder), entries(...notes)],
  );

/** Notes the step just before it is carried out. Null: it no longer counts. */
export const recordStep = (
  identity: ProductIdentity,
  holder: Holder,
  notes: LogEntry[],
) =>
  one(
    identity,
    `update osirus.live_sessions set ${logged("$5")}
      where ${STANDS} returning ${COLUMNS}`,
    [...held(holder), entries(...notes)],
  );

/** What a model call cost; counted even when its answer came too late. */
export const addCost = (
  identity: ProductIdentity,
  id: string,
  costUsd: number,
) =>
  queryAs(
    identity.userId,
    `update osirus.live_sessions set cost_usd = cost_usd + $3
      where user_id = $1::uuid and id = $2::uuid`,
    [identity.userId, id, costUsd],
  );

export const waitForPerson = (
  identity: ProductIdentity,
  holder: Holder,
  pending: Pending,
  notes: LogEntry[],
) =>
  one(
    identity,
    `update osirus.live_sessions set pending = $6::jsonb, ${logged("$5")}
      where ${STANDS} returning ${COLUMNS}`,
    [...held(holder), entries(...notes), JSON.stringify(pending)],
  );

export const finishTask = (
  identity: ProductIdentity,
  holder: Holder,
  result: { text: string; url: string | null },
  notes: LogEntry[],
) =>
  one(
    identity,
    `update osirus.live_sessions
        set result = $6, result_url = $7, ${logged("$5")}
      where ${STANDS} returning ${COLUMNS}`,
    [
      ...held(holder),
      entries(...notes, {
        by: "osirus",
        note: `reported: ${JSON.stringify(result.text)}`,
      }),
      result.text,
      result.url,
    ],
  );

/** Takes the approved action out, so that it is carried out at most once. */
export const takeApproved = async (
  identity: ProductIdentity,
  holder: Holder,
  approvedId: string,
) =>
  Boolean(
    await one(
      identity,
      `update osirus.live_sessions set approved = null
        where ${STANDS} and approved ->> 'id' = $5 returning ${COLUMNS}`,
      [...held(holder), approvedId],
    ),
  );

// ------------------------------------------------------- the person's words

/** A correction, an answer or a new task: it counts from the next step on. */
export const personSays = (
  identity: ProductIdentity,
  id: string,
  text: string,
) =>
  one(
    identity,
    `update osirus.live_sessions
        set revision = revision + 1, control = 'osirus', pending = null,
            approved = null, result = null, result_url = null, ${logged("$3")}
      where ${MINE} returning ${COLUMNS}`,
    [id, entries({ by: "person", text: `Du: „${text}“`, note: text })],
  );

/** The person's yes or no to exactly the action that was shown. */
export const personDecides = (
  identity: ProductIdentity,
  id: string,
  pendingId: string,
  allowed: boolean,
) =>
  one(
    identity,
    `update osirus.live_sessions
        set revision = revision + 1, pending = null,
            approved = case when $4::boolean then pending - 'card' - 'type' end,
            ${logged(`jsonb_build_array(
              jsonb_build_object('by', 'person', 'text',
                case when $4::boolean then 'Du hast freigegeben: '
                     else 'Du hast abgelehnt: ' end
                || (pending #>> '{deal,deed}')),
              jsonb_build_object('by', 'osirus', 'note',
                case when $4::boolean then 'the person approved: '
                     else 'the person REFUSED this, never try it again: ' end
                || (pending #>> '{deal,note}')))`)}
      where ${MINE} and control = 'osirus'
        and pending ->> 'id' = $3 and pending ->> 'type' = 'approval'
      returning ${COLUMNS}`,
    [id, pendingId, allowed],
  );

/** After a failure that was not the person's: simply once more. */
export const personRetries = (
  identity: ProductIdentity,
  id: string,
  pendingId: string,
) =>
  one(
    identity,
    `update osirus.live_sessions
        set revision = revision + 1, pending = null
      where ${MINE} and control = 'osirus'
        and pending ->> 'id' = $3 and (pending ->> 'retry')::boolean
      returning ${COLUMNS}`,
    [id, pendingId],
  );

export const takeControl = (identity: ProductIdentity, id: string) =>
  one(
    identity,
    `update osirus.live_sessions
        set revision = revision + 1, control = 'person', pending = null,
            approved = null, ${logged("$3")}
      where ${MINE} and control = 'osirus' and machine = 'ready'
      returning ${COLUMNS}`,
    [id, entries({ by: "person", text: "Du hast übernommen." })],
  );

export const giveBack = (identity: ProductIdentity, id: string) =>
  one(
    identity,
    `update osirus.live_sessions
        set revision = revision + 1, control = 'osirus', ${logged("$3")}
      where ${MINE} and control = 'person' returning ${COLUMNS}`,
    [
      id,
      entries(
        { by: "person", text: "Du hast zurückgegeben." },
        {
          by: "osirus",
          note: "the person used the controls and gave them back; go on from the page as it is now",
        },
      ),
    ],
  );

/** The person has typed on the computer: they may be signed in from now on. */
export const markPersonal = (identity: ProductIdentity, id: string) =>
  queryAs(
    identity.userId,
    `update osirus.live_sessions set personal = true
      where user_id = $1::uuid and id = $2::uuid and not personal`,
    [identity.userId, id],
  );

// ------------------------------------------------------------ what is shown

const time = (value: string | Date | null) =>
  value === null ? null : new Date(value).getTime();
export const endsAt = (row: LiveRow) => time(row.ends_at);
export const machineUntil = (row: LiveRow) => time(row.machine_until);

export function stateOf(row: LiveRow): LiveState {
  if (row.ended_at) return "ended";
  if (row.control === "person") return "person";
  if (row.pending) return "waiting";
  if (row.result !== null) return "done";
  return row.machine === "ready" ? "acting" : "starting";
}

function pendingView(pending: Pending | null): PendingView | null {
  if (!pending) return null;
  if (pending.type !== "approval") return pending;
  const { id, card, deal } = pending;
  return { id, type: "approval", card, at: deal.move.at };
}

export function viewOf(row: LiveRow): LiveView {
  const ends = endsAt(row);
  return {
    id: row.id,
    goal: row.goal,
    demo: row.demo,
    width: row.width,
    height: row.height,
    state: stateOf(row),
    revision: row.revision,
    steps: row.steps,
    maxSteps: row.max_steps,
    endsAt: ends === null ? null : new Date(ends).toISOString(),
    pending: pendingView(row.pending),
    result:
      row.result === null ? null : { text: row.result, url: row.result_url },
    end: row.end_reason
      ? { reason: row.end_reason, text: endSentence(row.end_reason, row.demo) }
      : null,
    log: row.log
      .flatMap(({ by, text }) => (text ? [{ by, text }] : []))
      .slice(-SHOWN_LINES),
  };
}
