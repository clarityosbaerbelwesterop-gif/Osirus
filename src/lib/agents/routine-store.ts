import "server-only";
import { randomUUID } from "node:crypto";
import type { ProductIdentity } from "../auth/bootstrap";
import { quotaEnforced, quotaStatusFor } from "../billing/enforce";
import { queryAs, querySystem } from "../db/client";
import { isOwnerUser } from "../gateway/owners";
import {
  describeRoutineSchedule,
  nextRoutineRun,
  parseRoutineSchedule,
  type RoutineCadence,
  type RoutineSchedule,
} from "./routine-schedule";
import {
  ROUTINE_LIMITS,
  runCeilings,
  type RoutineStatus,
  type RoutineView,
} from "./routines";

// A bot's routines: rows of osirus.automations that name the bot (agent_id).
//
// One planned time (run_slot) gives one message, however often it is
// started. A worker claims the time in one statement and holds it by a lease
// and by the number of its attempt; what it wrote is saved in the same
// statement that ends the claim, and only while the claim is still its own.

/** Runs of one planned time: the first and one more. */
export const MAX_ATTEMPTS = 2;

/** Longer than a worker can live (300 s), so a lease ends only after it. */
const LEASE = "6 minutes";

type Row = {
  id: string;
  organization_id: string;
  workspace_id: string;
  created_by: string;
  agent_id: string;
  name: string;
  objective: string;
  schedule: Record<string, unknown>;
  max_cost_usd: string | number | null;
  max_tokens: number | null;
  allowed_tools: string[] | null;
  enabled: boolean;
  session_id: string | null;
  next_run_at: Date | string | null;
  last_run_at: Date | string | null;
  last_status: string | null;
};

const COLUMNS = `id, organization_id, workspace_id, created_by, agent_id, name,
  objective, schedule, max_cost_usd, max_tokens, allowed_tools, enabled,
  session_id, next_run_at, last_run_at, last_status`;

/** The one tool a routine names: looking things up on the web. */
const WEB = "web";

const iso = (value: Date | string | null) =>
  value ? new Date(value).toISOString() : null;

function view(row: Row): RoutineView {
  const schedule = parseRoutineSchedule(row.schedule);
  return {
    id: row.id,
    name: row.name,
    objective: row.objective,
    schedule,
    scheduleLabel: describeRoutineSchedule(schedule),
    web: (row.allowed_tools ?? []).includes(WEB),
    enabled: row.enabled,
    nextRunAt: row.enabled ? iso(row.next_run_at) : null,
    lastRunAt: iso(row.last_run_at),
    lastStatus: row.last_status as RoutineStatus | null,
    sessionId: row.session_id,
  };
}

export type RoutineInput = {
  name: string;
  objective: string;
  schedule: RoutineSchedule;
  web: boolean;
};

/** What this person's plan allows, and how much of it is used. */
export async function routineAllowance(identity: ProductIdentity) {
  const [owner, used] = await Promise.all([
    isOwnerUser(identity.userId),
    queryAs<{ n: number }>(
      identity.userId,
      `select count(*)::int as n from osirus.automations
        where created_by = $1::uuid and agent_id is not null`,
      [identity.userId],
    ),
  ]);
  const plan =
    owner || !quotaEnforced()
      ? ("owner" as const)
      : ((await quotaStatusFor(identity.userId)).plan ?? ("free" as const));
  return { ...ROUTINE_LIMITS[plan], used: used[0]?.n ?? 0 };
}

export async function listRoutines(identity: ProductIdentity, agentId: string) {
  const rows = await queryAs<Row>(
    identity.userId,
    `select ${COLUMNS} from osirus.automations
      where workspace_id = $1::uuid and agent_id = $2::uuid
        and created_by = $3::uuid
      order by created_at`,
    [identity.workspaceId, agentId, identity.userId],
  );
  return rows.map(view);
}

export type RoutineRefusal = "limit" | "hourly";

/** Creates a routine, or says which part of the plan stands in the way. */
export async function createRoutine(
  identity: ProductIdentity,
  agentId: string,
  input: RoutineInput,
  now = new Date(),
): Promise<{ routine: RoutineView } | { refused: RoutineRefusal }> {
  const allowance = await routineAllowance(identity);
  if (input.schedule.cadence === "hourly" && !allowance.hourly)
    return { refused: "hourly" };
  const ceilings = runCeilings(input.schedule.cadence);
  const rows = await queryAs<Row>(
    identity.userId,
    `insert into osirus.automations
       (organization_id, workspace_id, created_by, agent_id, name, objective,
        trigger_kind, schedule, policy_preset, max_cost_usd, max_tokens,
        allowed_tools, notify_on, next_run_at)
     select $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'schedule',
            $7::jsonb, 'cautious', $8::numeric, $9::int, $10::text[],
            '{}'::text[], $11::timestamptz
      where (select count(*) from osirus.automations
              where created_by = $3::uuid and agent_id is not null) < $12::int
     returning ${COLUMNS}`,
    [
      identity.organizationId,
      identity.workspaceId,
      identity.userId,
      agentId,
      input.name,
      input.objective,
      JSON.stringify(input.schedule),
      ceilings.maxCostUsd,
      ceilings.maxTokens,
      input.web ? [WEB] : [],
      nextRoutineRun(input.schedule, now).toISOString(),
      allowance.routines,
    ],
  );
  return rows[0] ? { routine: view(rows[0]) } : { refused: "limit" };
}

/** Changes a routine; its next run is planned again from now. */
export async function updateRoutine(
  identity: ProductIdentity,
  agentId: string,
  id: string,
  change: Partial<RoutineInput> & { enabled?: boolean },
  now = new Date(),
): Promise<{ routine: RoutineView } | { refused: RoutineRefusal } | null> {
  const [current] = await queryAs<Row>(
    identity.userId,
    `select ${COLUMNS} from osirus.automations
      where id = $1::uuid and workspace_id = $2::uuid and agent_id = $3::uuid
        and created_by = $4::uuid`,
    [id, identity.workspaceId, agentId, identity.userId],
  );
  if (!current) return null;
  const schedule = change.schedule ?? parseRoutineSchedule(current.schedule);
  const enabled = change.enabled ?? current.enabled;
  if (
    enabled &&
    schedule.cadence === "hourly" &&
    !(await routineAllowance(identity)).hourly
  )
    return { refused: "hourly" };
  const ceilings = runCeilings(schedule.cadence);
  // A new time or switching on plans the next run again. Other changes leave
  // it, so a routine that is due just now still runs.
  const replan = Boolean(change.schedule) || (enabled && !current.enabled);
  const rows = await queryAs<Row>(
    identity.userId,
    `update osirus.automations
        set name = $5, objective = $6, schedule = $7::jsonb,
            allowed_tools = $8::text[], enabled = $9,
            max_cost_usd = $10::numeric, max_tokens = $11::int,
            next_run_at = coalesce($12::timestamptz, next_run_at),
            updated_at = now()
      where id = $1::uuid and workspace_id = $2::uuid and agent_id = $3::uuid
        and created_by = $4::uuid
      returning ${COLUMNS}`,
    [
      id,
      identity.workspaceId,
      agentId,
      identity.userId,
      change.name ?? current.name,
      change.objective ?? current.objective,
      JSON.stringify(schedule),
      (change.web ?? (current.allowed_tools ?? []).includes(WEB)) ? [WEB] : [],
      enabled,
      ceilings.maxCostUsd,
      ceilings.maxTokens,
      replan ? nextRoutineRun(schedule, now).toISOString() : null,
    ],
  );
  return rows[0] ? { routine: view(rows[0]) } : null;
}

export async function deleteRoutine(
  identity: ProductIdentity,
  agentId: string,
  id: string,
) {
  const rows = await queryAs<{ id: string }>(
    identity.userId,
    `delete from osirus.automations
      where id = $1::uuid and workspace_id = $2::uuid and agent_id = $3::uuid
        and created_by = $4::uuid
      returning id`,
    [id, identity.workspaceId, agentId, identity.userId],
  );
  return rows.length > 0;
}

/** "Run it now": its next planned time becomes this moment. */
export async function planRoutineNow(
  identity: ProductIdentity,
  agentId: string,
  id: string,
  now = new Date(),
): Promise<RoutineView | "running" | null> {
  const rows = await queryAs<Row & { busy: boolean }>(
    identity.userId,
    `with target as (
       select id, coalesce(run_lease_until > now(), false) as busy
         from osirus.automations
        where id = $1::uuid and workspace_id = $2::uuid
          and agent_id = $3::uuid and created_by = $4::uuid
     )
     update osirus.automations a
        set next_run_at = case when t.busy then a.next_run_at
                               else $5::timestamptz end
       from target t
      where a.id = t.id and a.enabled
      returning ${COLUMNS.replace(/\b(\w+)\b/g, "a.$1")}, t.busy`,
    [
      id,
      identity.workspaceId,
      agentId,
      identity.userId,
      new Date(now.getTime() - 1_000).toISOString(),
    ],
  );
  const row = rows[0];
  if (!row) return null;
  return row.busy ? "running" : view(row);
}

/** A planned time one worker holds. */
export type RoutineClaim = {
  id: string;
  identity: ProductIdentity;
  agentId: string;
  name: string;
  objective: string;
  schedule: RoutineSchedule;
  web: boolean;
  maxCostUsd: number | null;
  maxTokens: number | null;
  /** The thread it writes in, unless the person archived or deleted it. */
  sessionId: string | null;
  lastRunAt: Date | null;
  slot: Date;
  attempt: number;
};

type ClaimRow = Row & {
  slot: Date | string;
  attempt: number;
  open_session: string | null;
};

const CLAIM_COLUMNS = `a.id, a.organization_id, a.workspace_id, a.created_by,
  a.agent_id, a.name, a.objective, a.schedule, a.max_cost_usd, a.max_tokens,
  a.allowed_tools, a.enabled, a.session_id, a.next_run_at, a.last_run_at,
  a.last_status, a.run_slot as slot, a.run_attempts as attempt,
  (select s.id from osirus.sessions s
    where s.id = a.session_id and s.archived_at is null) as open_session`;

function toClaim(row: ClaimRow): RoutineClaim {
  return {
    id: row.id,
    identity: {
      userId: row.created_by,
      organizationId: row.organization_id,
      workspaceId: row.workspace_id,
    } as ProductIdentity,
    agentId: row.agent_id,
    name: row.name,
    objective: row.objective,
    schedule: parseRoutineSchedule(row.schedule),
    web: (row.allowed_tools ?? []).includes(WEB),
    maxCostUsd: row.max_cost_usd === null ? null : Number(row.max_cost_usd),
    maxTokens: row.max_tokens,
    sessionId: row.open_session,
    lastRunAt: row.last_run_at ? new Date(row.last_run_at) : null,
    slot: new Date(row.slot),
    attempt: Number(row.attempt),
  };
}

export type ClaimResult =
  | { kind: "claimed"; claim: RoutineClaim }
  /** Not now: planned for shortly after, or another worker holds it. */
  | { kind: "wait"; seconds: number }
  /** Its last attempt died without an end: give up on this time. */
  | { kind: "spent"; claim: RoutineClaim }
  /** Deleted, switched off, already run, or planned for another day. */
  | { kind: "none" };

/**
 * Takes a routine's planned time. One statement: of two workers that ask at
 * once the second waits for the first, then finds the lease and gets nothing.
 */
export async function claimRoutine(id: string): Promise<ClaimResult> {
  const claimed = await querySystem<ClaimRow>(
    `update osirus.automations a
        set run_attempts = case when a.run_slot = a.next_run_at
                                then a.run_attempts + 1 else 1 end,
            run_slot = a.next_run_at,
            run_lease_until = now() + interval '${LEASE}',
            last_status = 'running', updated_at = now()
      where a.id = $1::uuid and a.agent_id is not null and a.enabled
        and a.next_run_at <= now()
        and (a.run_lease_until is null or a.run_lease_until < now())
        and (a.run_slot is distinct from a.next_run_at or a.run_attempts < $2)
      returning ${CLAIM_COLUMNS}`,
    [id, MAX_ATTEMPTS],
  );
  if (claimed[0]) return { kind: "claimed", claim: toClaim(claimed[0]) };
  const [row] = await querySystem<
    ClaimRow & { due_in: number; lease_in: number | null }
  >(
    `select ${CLAIM_COLUMNS},
            extract(epoch from a.next_run_at - now())::float8 as due_in,
            extract(epoch from a.run_lease_until - now())::float8 as lease_in
       from osirus.automations a
      where a.id = $1::uuid and a.agent_id is not null and a.enabled
        and a.next_run_at is not null`,
    [id],
  );
  if (!row) return { kind: "none" };
  // The queue's clock runs a little ahead of the database's.
  if (row.due_in > 0)
    return row.due_in <= 120
      ? { kind: "wait", seconds: Math.ceil(row.due_in) + 1 }
      : { kind: "none" };
  if (row.lease_in !== null && row.lease_in > 0)
    return { kind: "wait", seconds: Math.ceil(row.lease_in) + 5 };
  return { kind: "spent", claim: toClaim(row) };
}

/** Gives the time back for its next attempt. */
export async function releaseRoutine(claim: RoutineClaim) {
  await querySystem(
    `update osirus.automations set run_lease_until = null, updated_at = now()
      where id = $1::uuid and run_slot = $2::timestamptz and run_attempts = $3`,
    [claim.id, claim.slot.toISOString(), claim.attempt],
  );
}

/** Ends the planned time without a message. True when it was still ours. */
export async function settleRoutine(
  claim: RoutineClaim,
  status: Exclude<RoutineStatus, "running" | "completed">,
  now = new Date(),
) {
  const rows = await querySystem<{ id: string }>(
    `update osirus.automations
        set next_run_at = case when next_run_at = run_slot
                               then $4::timestamptz else next_run_at end,
            last_run_at = case when $5 = 'quiet' then now()
                               else last_run_at end,
            last_status = $5, run_lease_until = null, updated_at = now()
      where id = $1::uuid and run_slot = $2::timestamptz and run_attempts = $3
        and next_run_at is not null
      returning id`,
    [
      claim.id,
      claim.slot.toISOString(),
      claim.attempt,
      nextRoutineRun(claim.schedule, now).toISOString(),
      status,
    ],
  );
  return rows.length > 0;
}

/**
 * Ends the planned time with the bot's message, both or neither: a worker
 * whose claim ended meanwhile (it was slow and another one took over, or the
 * routine was deleted) writes nothing. Runs as the person, so the message is
 * theirs like any other in the chat.
 */
export async function settleWithMessage(
  claim: RoutineClaim,
  message: { content: string; metadata: Record<string, unknown> },
  now = new Date(),
) {
  const sessionId = claim.sessionId ?? randomUUID();
  const rows = await queryAs<{ id: string }>(
    claim.identity.userId,
    `with done as (
       update osirus.automations
          set next_run_at = case when next_run_at = run_slot
                                 then $4::timestamptz else next_run_at end,
              last_run_at = now(), last_status = 'completed',
              run_lease_until = null, session_id = $5::uuid,
              updated_at = now()
        where id = $1::uuid and run_slot = $2::timestamptz
          and run_attempts = $3 and run_lease_until is not null
        returning organization_id, workspace_id, created_by
     ), thread as (
       insert into osirus.sessions
         (id, organization_id, workspace_id, title, created_by, surface)
       select $5::uuid, organization_id, workspace_id, $6, created_by, 'bot'
         from done
       on conflict (id) do update set updated_at = now()
       returning id
     ), message as (
       insert into osirus.messages
         (organization_id, workspace_id, session_id, run_id, role, content,
          metadata)
       select organization_id, workspace_id, $5::uuid, null, 'assistant', $7,
              $8::jsonb
         from done
       returning id
     )
     select message.id from message, thread`,
    [
      claim.id,
      claim.slot.toISOString(),
      claim.attempt,
      nextRoutineRun(claim.schedule, now).toISOString(),
      sessionId,
      claim.name,
      message.content,
      JSON.stringify(message.metadata),
    ],
  );
  return rows[0] ? { messageId: rows[0].id, sessionId } : null;
}

/** When the routine runs next, after a settled time. */
export async function nextPlanned(id: string) {
  const [row] = await querySystem<{ next_run_at: Date | string }>(
    `select next_run_at from osirus.automations
      where id = $1::uuid and agent_id is not null and enabled
        and next_run_at is not null`,
    [id],
  );
  return row ? new Date(row.next_run_at) : null;
}

/** Everything planned until `until`, overdue times included. */
export async function routinesDueBy(until: Date, limit = 1_000) {
  const rows = await querySystem<{ id: string; next_run_at: Date | string }>(
    `select id, next_run_at from osirus.automations
      where agent_id is not null and enabled and next_run_at <= $1::timestamptz
      order by next_run_at
      limit $2`,
    [until.toISOString(), limit],
  );
  return rows.map((row) => ({ id: row.id, at: new Date(row.next_run_at) }));
}

export type { RoutineCadence, RoutineSchedule, RoutineView };
