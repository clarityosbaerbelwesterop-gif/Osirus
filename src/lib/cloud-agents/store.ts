import "server-only";
import type { ProductIdentity } from "@/lib/auth/bootstrap";
import {
  parseCodingPermission,
  type CodingPermission,
} from "@/lib/coding/intent";
import { queryAs } from "@/lib/db/client";
import { CLOUD_AGENT_FILES_KEEP_DAYS } from "@/lib/privacy/retention";
import { parseEffort, type EffortId } from "@/lib/product/surfaces";
import { activityLabel, failureMessage, toolLabel } from "@/lib/ui/labels";
import {
  failureCause,
  PERSON_EVENTS,
  PERSON_PREFIXES,
} from "@/lib/ui/run-view";
import type { WorkPlace } from "./goal";
import { DEMOS_PER_DAY, type CloudAgentAllowance } from "./limits";
import { answerText } from "./outcome";
import {
  cloudAgentStatus,
  type CloudAgentFile,
  type CloudAgentItem,
  type CloudAgentList,
  type CloudAgentMessage,
  type CloudAgentStatus,
  type CloudAgentView,
} from "./types";

// The rows of cloud agents (migration 049). Everything here runs as the
// person: another person's agent is not refused, it is not there.

const PAGE = 50;

const iso = (value: string | Date) => new Date(value).toISOString();
const isoOrNull = (value: string | Date | null) => (value ? iso(value) : null);

type ItemRow = {
  id: string;
  title: string;
  goal: string;
  kind: "code" | "task";
  repository: string | null;
  branch: string | null;
  started_by: "person" | "bot";
  agent_id: string | null;
  bot_name: string | null;
  demo: boolean;
  archived_at: string | Date | null;
  session_id: string | null;
  pull_request_url: string | null;
  starting: boolean;
  run_id: string | null;
  run_status: string | null;
  paused: boolean;
  began: string | Date;
  ended: string | Date | null;
  step: string | null;
  asked: string | null;
  asked_tool: string | null;
  asked_title: string | null;
  answers: string[] | null;
  error_code: string | null;
  error_message: string | null;
  failure_class: string | null;
  last_error: string | null;
};

/**
 * One agent with what its latest run says: the conversation's latest, so a
 * task the person went on with in Code shows how that goes. $1 are the event
 * types a person reads as steps, $2 their prefixes.
 */
const FROM_AGENTS = `
  from osirus.cloud_agents c
  left join osirus.agents bot on bot.id = c.agent_id
  cross join lateral (
    select coalesce(c.starting_since > now() - interval '5 minutes', false)
           as starting
  ) begin
  left join lateral (
    select r.id, r.status, r.paused_at, r.created_at, r.completed_at,
           r.error_code, r.error_message
      from osirus.runs r
     where r.session_id = c.session_id
     order by r.created_at desc
     limit 1
  ) run on true
  cross join lateral (
    select not begin.starting
           and coalesce(run.status in ('completed', 'failed', 'cancelled'), true)
           as over
  ) state`;

const ITEM = `
  select c.id, c.title, c.goal, c.kind, c.repository, c.branch, c.started_by,
         c.agent_id, bot.name as bot_name, c.demo, c.archived_at,
         c.session_id, c.pull_request_url, begin.starting,
         run.id as run_id, run.status as run_status,
         run.paused_at is not null as paused,
         case when begin.starting then c.starting_since
              else coalesce(run.created_at, c.created_at) end as began,
         case when state.over then run.completed_at end as ended,
         step.summary as step,
         asked.status as asked, asked.tool as asked_tool,
         asked.title as asked_title,
         said.answers, run.error_code, run.error_message,
         cause.failure_class, cause.last_error
  ${FROM_AGENTS}
  left join lateral (
    select e.summary
      from osirus.run_events e
     where e.run_id = run.id and e.visibility = 'user'
       and (e.type = any($1::text[]) or e.type like any($2::text[]))
     order by e.sequence desc
     limit 1
  ) step on true
  left join lateral (
    select a.status, a.request ->> 'toolId' as tool,
           a.request ->> 'title' as title
      from osirus.approvals a
     where a.run_id = run.id and run.status = 'waiting_for_approval'
     order by a.created_at desc
     limit 1
  ) asked on true
  left join lateral (
    select array_agg(left(m.content, 2000) order by m.created_at, m.id)
           as answers
      from osirus.messages m
     where m.run_id = run.id and m.role = 'assistant'
       and run.status = 'completed'
  ) said on true
  left join lateral (
    select a.failure_class, a.last_error
      from osirus.run_attempts a
      join osirus.run_stages s on s.id = a.stage_id
     where a.run_id = run.id and run.status = 'failed' and s.status = 'failed'
       and coalesce(a.failure_class, a.last_error) is not null
     order by a.started_at desc nulls last, a.attempt_number desc
     limit 1
  ) cause on true`;

const STEP_TYPES = [
  [...PERSON_EVENTS],
  PERSON_PREFIXES.map((prefix) => `${prefix}%`),
];

/** What it does, wants or left, in words; see CloudAgentItem.activity. */
function activityOf(row: ItemRow, status: CloudAgentStatus) {
  switch (status) {
    case "starting":
      return null;
    case "waiting":
      if (row.asked_tool)
        return toolLabel(row.asked_tool, row.asked_title ?? undefined);
      break;
    case "done": {
      const said = answerText(row.answers ?? []);
      if (said) return said;
      break;
    }
    case "failed":
      if (row.run_id)
        return failureMessage(
          ...failureCause(
            {
              run: {
                errorCode: row.error_code,
                errorMessage: row.error_message,
              },
              attempts: [
                {
                  failure_class: row.failure_class,
                  last_error: row.last_error,
                },
              ],
            },
            undefined,
          ),
        );
  }
  return row.step ? activityLabel(row.step) : null;
}

function itemOf(row: ItemRow): CloudAgentItem {
  const status = cloudAgentStatus({
    runStatus: row.run_status,
    starting: row.starting,
    paused: row.paused,
    decided: row.asked === "approved" || row.asked === "rejected",
  });
  return {
    id: row.id,
    title: row.title,
    goal: row.goal,
    kind: row.kind,
    repository: row.repository,
    branch: row.branch,
    status,
    activity: activityOf(row, status),
    startedBy:
      row.started_by === "bot"
        ? { bot: true, id: row.agent_id, name: row.bot_name ?? "Bot" }
        : { bot: false },
    demo: row.demo,
    archived: row.archived_at !== null,
    runId: row.run_id,
    startedAt: iso(row.began),
    endedAt: isoOrNull(row.ended),
    pullRequest: row.pull_request_url,
  };
}

/**
 * A page of a person's agents: what is at work first, then what ended last.
 * `before` continues behind the last finished agent of the page before.
 */
export async function listCloudAgents(
  identity: ProductIdentity,
  allowance: CloudAgentAllowance,
  input: { view: CloudAgentView; before?: string | null },
): Promise<CloudAgentList> {
  const mine = [identity.userId, identity.workspaceId];
  const [rows, [summary]] = await Promise.all([
    queryAs<ItemRow>(
      identity.userId,
      `${ITEM}
        where c.user_id = $3::uuid and c.workspace_id = $4::uuid
          and (c.archived_at is not null) = ($5 = 'archive')
          and ($5 in ('all', 'archive') or state.over = ($5 = 'done'))
          and ($6::timestamptz is null
               or (state.over
                   and coalesce(run.created_at, c.created_at) < $6::timestamptz))
        order by state.over, began desc, c.id
        limit ${PAGE + 1}`,
      [...STEP_TYPES, ...mine, input.view, input.before ?? null],
    ),
    queryAs<{
      everything: number;
      active: number;
      done: number;
      archive: number;
      at_work: number;
      demos: number;
      oldest_demo: string | Date | null;
    }>(
      identity.userId,
      `select count(*) filter (where c.archived_at is null)::int as everything,
              count(*) filter (where c.archived_at is null and not state.over)::int as active,
              count(*) filter (where c.archived_at is null and state.over)::int as done,
              count(*) filter (where c.archived_at is not null)::int as archive,
              osirus.cloud_agents_at_work($1::uuid) as at_work,
              (select count(*)::int from osirus.cloud_agents d
                where d.user_id = $1::uuid and d.demo
                  and d.created_at > now() - interval '24 hours') as demos,
              (select min(d.created_at) from osirus.cloud_agents d
                where d.user_id = $1::uuid and d.demo
                  and d.created_at > now() - interval '24 hours') as oldest_demo
         ${FROM_AGENTS}
        where c.user_id = $1::uuid and c.workspace_id = $2::uuid`,
      mine,
    ),
  ]);
  const page = rows.slice(0, PAGE);
  return {
    agents: page.map((row) => {
      const item = itemOf(row);
      return { ...item, goal: item.goal.slice(0, 240) };
    }),
    more: rows.length > PAGE,
    counts: {
      all: summary?.everything ?? 0,
      active: summary?.active ?? 0,
      done: summary?.done ?? 0,
      archive: summary?.archive ?? 0,
    },
    room: {
      atOnce: allowance.atOnce,
      atWork: summary?.at_work ?? 0,
      demo: allowance.demo,
      demoFreeAt:
        allowance.demo && summary?.oldest_demo && summary.demos >= DEMOS_PER_DAY
          ? new Date(
              new Date(summary.oldest_demo).getTime() + 86_400_000,
            ).toISOString()
          : null,
    },
  };
}

export type StoredCloudAgent = CloudAgentItem & {
  sessionId: string | null;
  requestId: string;
  botSessionId: string | null;
  pullRequestBranch: string | null;
  /** The settings of its latest run, for the next one. */
  settings: RunSettings;
};

export type RunSettings = {
  permission: CodingPermission;
  model: string | null;
  effort: EffortId | null;
};

export function runSettings(input: unknown): RunSettings {
  const coding =
    input && typeof input === "object"
      ? (input as { coding?: unknown }).coding
      : null;
  const row =
    coding && typeof coding === "object"
      ? (coding as Record<string, unknown>)
      : {};
  return {
    permission: parseCodingPermission(row.permission),
    model: typeof row.model === "string" && row.model ? row.model : null,
    effort: row.effortChosen === true ? parseEffort(row.effort) : null,
  };
}

/** One agent of this person, or null. */
export async function loadCloudAgent(
  identity: ProductIdentity,
  cloudAgentId: string,
): Promise<StoredCloudAgent | null> {
  const [rows, details] = await Promise.all([
    queryAs<ItemRow>(
      identity.userId,
      `${ITEM}
        where c.id = $3::uuid and c.user_id = $4::uuid
          and c.workspace_id = $5::uuid`,
      [...STEP_TYPES, cloudAgentId, identity.userId, identity.workspaceId],
    ),
    queryAs<{
      request_id: string;
      bot_session_id: string | null;
      pull_request_branch: string | null;
      input: unknown;
    }>(
      identity.userId,
      `select c.request_id, c.bot_session_id, c.pull_request_branch,
              (select r.input from osirus.runs r
                where r.session_id = c.session_id
                order by r.created_at desc limit 1) as input
         from osirus.cloud_agents c
        where c.id = $1::uuid and c.user_id = $2::uuid`,
      [cloudAgentId, identity.userId],
    ),
  ]);
  const row = rows[0];
  const detail = details[0];
  if (!row || !detail) return null;
  const input =
    typeof detail.input === "string"
      ? (JSON.parse(detail.input) as unknown)
      : detail.input;
  return {
    ...itemOf(row),
    sessionId: row.session_id,
    requestId: detail.request_id,
    botSessionId: detail.bot_session_id,
    pullRequestBranch: detail.pull_request_branch,
    settings: runSettings(input),
  };
}

export type Origin = { botId: string; botSessionId: string | null };

export type Reserved =
  | { outcome: "reserved" | "known"; cloudAgentId: string }
  | { outcome: "busy" }
  | { outcome: "used"; freeAt: string };

/** Take a place for a new agent, or say why there is none. */
export async function reserveCloudAgent(
  identity: ProductIdentity,
  allowance: CloudAgentAllowance,
  input: WorkPlace & {
    requestId: string;
    title: string;
    goal: string;
    origin: Origin | null;
  },
): Promise<Reserved> {
  const [row] = await queryAs<{
    outcome: "known" | "busy" | "used" | "reserved";
    cloud_agent_id: string | null;
    free_at: string | Date | null;
  }>(
    identity.userId,
    `select outcome, cloud_agent_id, free_at
       from osirus.reserve_cloud_agent(
         $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7, $8, $9, $10,
         $11::uuid, $12::uuid, $13::int, $14::boolean, $15::int)`,
    [
      identity.organizationId,
      identity.workspaceId,
      identity.userId,
      input.requestId,
      input.kind,
      input.title,
      input.goal,
      input.repository,
      input.branch,
      input.origin ? "bot" : "person",
      input.origin?.botId ?? null,
      input.origin?.botSessionId ?? null,
      allowance.atOnce,
      allowance.demo,
      DEMOS_PER_DAY,
    ],
  );
  if (!row) throw new Error("cloud_agent_not_reserved");
  if (row.outcome === "busy") return { outcome: "busy" };
  if (row.outcome === "used")
    return { outcome: "used", freeAt: iso(row.free_at ?? new Date()) };
  if (!row.cloud_agent_id) throw new Error("cloud_agent_not_reserved");
  return { outcome: row.outcome, cloudAgentId: row.cloud_agent_id };
}

/** Take a place for a further run of an agent. */
export async function reserveNextRun(
  identity: ProductIdentity,
  allowance: CloudAgentAllowance,
  cloudAgentId: string,
) {
  const [row] = await queryAs<{
    outcome: "missing" | "working" | "busy" | "reserved";
  }>(
    identity.userId,
    `select outcome
       from osirus.reserve_cloud_agent_run($1::uuid, $2::uuid, $3::int)`,
    [cloudAgentId, identity.userId, allowance.atOnce],
  );
  return row?.outcome ?? "missing";
}

/** The run exists: the agent is at work on it. */
export async function bindRun(
  identity: ProductIdentity,
  input: {
    cloudAgentId: string;
    runId: string;
    sessionId: string;
    demo: boolean;
  },
) {
  await queryAs(
    identity.userId,
    `with agent as (
       update osirus.cloud_agents
          set run_id = $2::uuid, session_id = $3::uuid, demo = $4::boolean,
              starting_since = null, archived_at = null
        where id = $1::uuid and user_id = $5::uuid
        returning session_id, title
     )
     update osirus.sessions s
        set cloud_agent = true, title = agent.title
       from agent
      where s.id = agent.session_id`,
    [
      input.cloudAgentId,
      input.runId,
      input.sessionId,
      input.demo,
      identity.userId,
    ],
  );
}

/** The start was refused: its place is free again, and a new agent is gone. */
export async function releasePlace(
  identity: ProductIdentity,
  cloudAgentId: string,
) {
  await queryAs(
    identity.userId,
    `with gone as (
       delete from osirus.cloud_agents
        where id = $1::uuid and user_id = $2::uuid and session_id is null
          and created_at > now() - interval '5 minutes'
        returning id
     )
     update osirus.cloud_agents
        set starting_since = null
      where id = $1::uuid and user_id = $2::uuid
        and not exists (select 1 from gone)`,
    [cloudAgentId, identity.userId],
  );
}

/** Rename the agent and its conversation; false when it is not theirs. */
export async function renameCloudAgent(
  identity: ProductIdentity,
  cloudAgentId: string,
  title: string,
) {
  const rows = await queryAs<{ id: string }>(
    identity.userId,
    `with agent as (
       update osirus.cloud_agents set title = $3
        where id = $1::uuid and user_id = $2::uuid and workspace_id = $4::uuid
        returning id, session_id
     ), conversation as (
       update osirus.sessions s set title = $3
         from agent
        where s.id = agent.session_id
        returning s.id
     )
     select id from agent`,
    [cloudAgentId, identity.userId, title, identity.workspaceId],
  );
  return rows.length > 0;
}

/** Into the archive or back out of it; false when it is not theirs. */
export async function archiveCloudAgent(
  identity: ProductIdentity,
  cloudAgentId: string,
  archived: boolean,
) {
  const rows = await queryAs<{ id: string }>(
    identity.userId,
    `update osirus.cloud_agents
        set archived_at = case when $3 then coalesce(archived_at, now()) end
      where id = $1::uuid and user_id = $2::uuid and workspace_id = $4::uuid
      returning id`,
    [cloudAgentId, identity.userId, archived, identity.workspaceId],
  );
  return rows.length > 0;
}

/** The newest messages of an agent's conversation, oldest first. */
export async function listMessages(
  identity: ProductIdentity,
  sessionId: string,
): Promise<CloudAgentMessage[]> {
  const rows = await queryAs<{
    id: string;
    role: CloudAgentMessage["role"];
    content: string;
    created_at: string | Date;
    run_id: string | null;
  }>(
    identity.userId,
    `select id, role, content, created_at, run_id
       from osirus.messages
      where session_id = $1::uuid
      order by created_at desc, id desc
      limit 200`,
    [sessionId],
  );
  return rows.reverse().map((row) => ({
    id: row.id,
    role: row.role,
    content: row.content,
    createdAt: iso(row.created_at),
    runId: row.run_id,
  }));
}

/** What an agent left behind, without the content. */
export async function listCloudAgentFiles(
  identity: ProductIdentity,
  cloudAgentId: string,
): Promise<{ files: CloudAgentFile[]; until: string | null }> {
  const rows = await queryAs<{
    id: string;
    path: string;
    media_type: string;
    bytes: number;
    role: "file" | "changes";
    created_at: string | Date;
  }>(
    identity.userId,
    `select id, path, media_type, bytes, role, created_at
       from osirus.cloud_agent_files
      where cloud_agent_id = $1::uuid and user_id = $2::uuid
      order by role, path`,
    [cloudAgentId, identity.userId],
  );
  const oldest = Math.min(
    ...rows.map((row) => new Date(row.created_at).getTime()),
  );
  return {
    files: rows.map((row) => ({
      id: row.id,
      path: row.path,
      mediaType: row.media_type,
      bytes: row.bytes,
      changes: row.role === "changes",
    })),
    until: rows.length
      ? new Date(
          oldest + CLOUD_AGENT_FILES_KEEP_DAYS * 86_400_000,
        ).toISOString()
      : null,
  };
}

/** One file with its content, or null. */
export async function loadCloudAgentFile(
  identity: ProductIdentity,
  cloudAgentId: string,
  fileId: string,
): Promise<{ path: string; mediaType: string; content: Buffer } | null> {
  const [row] = await queryAs<{
    path: string;
    media_type: string;
    content_base64: string;
  }>(
    identity.userId,
    `select path, media_type, content_base64
       from osirus.cloud_agent_files
      where id = $1::uuid and cloud_agent_id = $2::uuid and user_id = $3::uuid`,
    [fileId, cloudAgentId, identity.userId],
  );
  return row
    ? {
        path: row.path,
        mediaType: row.media_type,
        content: Buffer.from(row.content_base64, "base64"),
      }
    : null;
}
