import { randomUUID } from "node:crypto";
import type { TestDatabase, TestIdentity } from "./pglite";

// Rows of a cloud agent at any point of its life, written directly: for the
// tests of what is shown and what happens next, not of how it started.

export type SeedCloudAgent = {
  title?: string;
  goal?: string;
  kind?: "code" | "task";
  repository?: string | null;
  branch?: string | null;
  /** Null: no run and no conversation yet. */
  runStatus?: string | null;
  permission?: string;
  /** Minutes since its run began. */
  minutesAgo?: number;
  archived?: boolean;
  demo?: boolean;
  /** The last step a person reads. */
  step?: string;
  answer?: string;
  bot?: { id: string; sessionId: string | null };
  /** Its end was told already. */
  told?: boolean;
};

export async function seedCloudAgent(
  db: TestDatabase,
  identity: TestIdentity,
  input: SeedCloudAgent = {},
) {
  const {
    title = "Preise vergleichen",
    goal = "Vergleiche die Preise dreier Anbieter.",
    kind = "task",
    repository = null,
    branch = null,
    runStatus = "running",
    permission = "autonomous",
    minutesAgo = 10,
    bot = null,
  } = input;
  const { organizationId, workspaceId, userId } = identity;
  const began = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const over = ["completed", "failed", "cancelled"].includes(runStatus ?? "");
  const requestId = randomUUID();
  let sessionId: string | null = null;
  let runId: string | null = null;
  if (runStatus) {
    const [session] = await db.raw<{ id: string }>(
      `insert into osirus.sessions
         (organization_id, workspace_id, title, created_by, surface, cloud_agent)
       values ($1, $2, $3, $4, 'coding', true) returning id`,
      [organizationId, workspaceId, title, userId],
    );
    sessionId = session!.id;
    const [run] = await db.raw<{ id: string }>(
      `insert into osirus.runs
         (organization_id, workspace_id, session_id, requested_by, objective,
          primary_capability, complexity, status, input, created_at,
          completed_at, request_id)
       values ($1, $2, $3, $4, $5, 'coding', 'high', $6, $7::jsonb, $8,
               case when $9::boolean then $8::timestamptz + interval '4 minutes' end,
               $10)
       returning id`,
      [
        organizationId,
        workspaceId,
        sessionId,
        userId,
        goal,
        runStatus,
        JSON.stringify({
          surface: "coding",
          coding: {
            repository: kind === "code" ? repository : "osirus:computer",
            branch: branch ?? "main",
            permission,
          },
        }),
        began,
        over,
        requestId,
      ],
    );
    runId = run!.id;
    await db.raw(
      `insert into osirus.messages
         (organization_id, workspace_id, session_id, run_id, role, content,
          created_at)
       values ($1, $2, $3, $4, 'user', $5, $6)`,
      [organizationId, workspaceId, sessionId, runId, goal, began],
    );
    if (input.answer)
      await db.raw(
        `insert into osirus.messages
           (organization_id, workspace_id, session_id, run_id, role, content)
         values ($1, $2, $3, $4, 'assistant', $5)`,
        [organizationId, workspaceId, sessionId, runId, input.answer],
      );
    if (input.step)
      await db.raw(
        `insert into osirus.run_events
           (run_id, sequence, type, visibility, summary)
         values ($1, 1, 'agent.step', 'user', $2)`,
        [runId, input.step],
      );
  }
  const [agent] = await db.raw<{ id: string }>(
    `insert into osirus.cloud_agents
       (organization_id, workspace_id, user_id, started_by, agent_id,
        bot_session_id, kind, title, goal, repository, branch, session_id,
        run_id, request_id, reported_run_id, demo, archived_at, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
             case when $15::boolean then $13::uuid end, $16,
             case when $17::boolean then now() end, $18)
     returning id`,
    [
      organizationId,
      workspaceId,
      userId,
      bot ? "bot" : "person",
      bot?.id ?? null,
      bot?.sessionId ?? null,
      kind,
      title,
      goal,
      repository,
      branch,
      sessionId,
      runId,
      requestId,
      Boolean(input.told),
      Boolean(input.demo),
      Boolean(input.archived),
      began,
    ],
  );
  return { id: agent!.id, sessionId, runId, requestId };
}

/** Somebody else who works in the same workspace. */
export async function seedColleague(db: TestDatabase, identity: TestIdentity) {
  const other = await db.seedTenant("colleague");
  await db.raw(
    `insert into osirus.organization_memberships
       (organization_id, user_id, role)
     values ($1, $2, 'member')`,
    [identity.organizationId, other.userId],
  );
  await db.raw(
    `insert into osirus.workspace_memberships
       (workspace_id, organization_id, user_id, role)
     values ($1, $2, $3, 'editor')`,
    [identity.workspaceId, identity.organizationId, other.userId],
  );
  return { ...identity, userId: other.userId };
}
