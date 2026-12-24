import { randomUUID } from "node:crypto";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { seedCloudAgent } from "./helpers/cloud-agents";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

// The end of a cloud agent's run reaches its person once, whoever closed the
// run, and leads them to the agent's page.

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));

const { settleCloudAgentRun, settleEndedCloudAgents } =
  await import("../src/lib/cloud-agents/settle");
const { onRunSettled } = await import("../src/lib/automations/store");
const { closeAbandonedWaits } = await import("../src/lib/runtime/recovery");
const { RuntimeRepository } = await import("../src/lib/runtime/repository");
const { listNotifications } = await import("../src/lib/product/notifications");
const { listApprovals } = await import("../src/lib/product/approvals");
const { sessionHref } = await import("../src/lib/product/surfaces");

let db: TestDatabase;
let me: TestIdentity;
beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  me = await db.seedTenant("settle");
});

const inbox = () => listNotifications(me);

describe("the end of a cloud agent's run", () => {
  it("is told once, with what came of it", async () => {
    // Arrange: done, with a report and a file
    const agent = await seedCloudAgent(db, me, {
      runStatus: "completed",
      answer:
        "## Ergebnis\n\nAnbieter B ist am günstigsten. Er kostet 12 Euro im Monat. Alles Weitere steht in der Tabelle.",
    });
    await db.raw(
      `insert into osirus.cloud_agent_files
         (organization_id, workspace_id, user_id, cloud_agent_id, run_id, role,
          path, media_type, bytes, content_base64)
       values ($1, $2, $3, $4, $5, 'file', 'preise.csv', 'text/csv', 0, '')`,
      [me.organizationId, me.workspaceId, me.userId, agent.id, agent.runId],
    );

    // Act: the worker that closed the run, then the request that drove it
    await onRunSettled(me, {
      id: agent.runId!,
      status: "completed",
      automationId: null,
      objective: "Vergleiche die Preise dreier Anbieter.",
    });
    const again = await settleCloudAgentRun(me, agent.runId!);

    // Assert
    expect(again).toBe(false);
    const entries = await inbox();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: "automation_completed",
      title: "Cloud Agent fertig: Preise vergleichen",
      body: "Anbieter B ist am günstigsten. Er kostet 12 Euro im Monat. 1 Datei liegt bereit.",
      cloudAgentId: agent.id,
      read: false,
    });
    // It opens on the agent's page, not in Code.
    expect(
      sessionHref({
        id: entries[0]!.sessionId!,
        surface: "coding",
        cloudAgentId: entries[0]!.cloudAgentId,
      }),
    ).toBe(`/app/cloud/${agent.id}`);
  });

  it("says why when it failed", async () => {
    // Arrange: its model could not be reached
    const agent = await seedCloudAgent(db, me, { runStatus: "failed" });
    await db.raw(
      `update osirus.runs
          set error_code = 'provider_unavailable',
              error_message = '503 upstream connect error'
        where id = $1`,
      [agent.runId],
    );

    // Act
    await settleCloudAgentRun(me, agent.runId!);

    // Assert: in words for a person, without the provider's text
    const [entry] = await inbox();
    expect(entry).toMatchObject({
      kind: "automation_failed",
      title: "Cloud Agent fehlgeschlagen: Preise vergleichen",
    });
    expect(entry!.body.length).toBeGreaterThan(20);
    expect(entry!.body).not.toMatch(/503|provider|upstream/);
  });

  it("is told by the scheduler when an approval was never decided", async () => {
    // Arrange: it waits for a decision whose hour is over since yesterday
    const agent = await seedCloudAgent(db, me, {
      runStatus: "waiting_for_approval",
      permission: "ask",
    });
    await db.raw(
      `insert into osirus.approvals
         (organization_id, workspace_id, run_id, action, risk, status, expires_at)
       values ($1, $2, $3, 'git.deliver', 'high', 'requested',
               now() - interval '25 hours')`,
      [me.organizationId, me.workspaceId, agent.runId],
    );
    await db.raw("alter table osirus.runs disable trigger user");
    await db.raw(
      "update osirus.runs set updated_at = now() - interval '25 hours' where id = $1",
      [agent.runId],
    );
    await db.raw("alter table osirus.runs enable trigger user");

    // Act: one tick
    await closeAbandonedWaits();
    const told = await settleEndedCloudAgents();

    // Assert
    expect(told).toBe(1);
    expect(await inbox()).toMatchObject([
      {
        kind: "automation_failed",
        title: "Cloud Agent beendet: Preise vergleichen",
        body: expect.stringContaining("nicht entschieden"),
      },
    ]);
    expect(await settleEndedCloudAgents()).toBe(0);
  });

  it("is no news to the person who stopped it", async () => {
    const agent = await seedCloudAgent(db, me, { runStatus: "cancelled" });

    await settleEndedCloudAgents();

    expect(await inbox()).toEqual([]);
    // And no tick looks at it again.
    expect(await settleCloudAgentRun(me, agent.runId!)).toBe(false);
  });

  it("is not told while it works", async () => {
    await seedCloudAgent(db, me, { runStatus: "running" });
    await seedCloudAgent(db, me, { runStatus: "waiting_for_approval" });

    expect(await settleEndedCloudAgents()).toBe(0);
    expect(await inbox()).toEqual([]);
  });
});

describe("a start whose function was gone before the agent had its run", () => {
  const cutStart = async (minutes: number) => {
    const agent = await seedCloudAgent(db, me, { runStatus: "running" });
    // The run is there; the agent's row does not know it yet.
    await db.raw("alter table osirus.cloud_agents disable trigger user");
    await db.raw(
      `update osirus.cloud_agents
          set run_id = null, session_id = null,
              starting_since = now() - make_interval(mins => $2)
        where id = $1`,
      [agent.id, minutes],
    );
    await db.raw("alter table osirus.cloud_agents enable trigger user");
    await db.raw(
      "update osirus.sessions set cloud_agent = false where id = $1",
      [agent.sessionId],
    );
    return agent;
  };
  const rowOf = async (id: string) =>
    (
      await db.raw<{
        run_id: string | null;
        session_id: string | null;
        cloud_agent: boolean | null;
        starting_since: string | null;
      }>(
        `select c.run_id, c.session_id, c.starting_since, s.cloud_agent
           from osirus.cloud_agents c
           left join osirus.sessions s on s.id = c.session_id
          where c.id = $1`,
        [id],
      )
    )[0];

  it("gets its run from the next tick", async () => {
    const agent = await cutStart(6);

    await settleEndedCloudAgents();

    expect(await rowOf(agent.id)).toEqual({
      run_id: agent.runId,
      session_id: agent.sessionId,
      cloud_agent: true,
      starting_since: null,
    });
  });

  it("is left alone while it may still be starting", async () => {
    const agent = await cutStart(1);

    await settleEndedCloudAgents();

    expect(await rowOf(agent.id)).toMatchObject({ run_id: null });
  });

  it("gets its next run when a follow-up was cut", async () => {
    // Arrange: a second run in the same conversation nobody noted down
    const agent = await seedCloudAgent(db, me, {
      runStatus: "completed",
      told: true,
    });
    const [next] = await db.raw<{ id: string }>(
      `insert into osirus.runs
         (organization_id, workspace_id, session_id, requested_by, objective,
          primary_capability, complexity, status, input, request_id)
       values ($1, $2, $3, $4, 'Weiter', 'coding', 'high', 'completed',
               '{"surface":"coding"}', $5)
       returning id`,
      [
        me.organizationId,
        me.workspaceId,
        agent.sessionId,
        me.userId,
        randomUUID(),
      ],
    );
    await db.raw(
      "update osirus.cloud_agents set starting_since = now() - interval '6 minutes' where id = $1",
      [agent.id],
    );

    // Act
    const told = await settleEndedCloudAgents();

    // Assert: bound, and its end told in the same tick
    expect((await rowOf(agent.id))!.run_id).toBe(next!.id);
    expect(told).toBe(1);
  });
});

describe("a cloud agent's conversation", () => {
  it("is on its own page, not among the conversations of Code", async () => {
    // Arrange: one Code task, and a cloud agent that moved after it
    const repository = new RuntimeRepository(me.userId);
    const [code] = await db.raw<{ id: string }>(
      `insert into osirus.sessions
         (organization_id, workspace_id, title, created_by, surface, updated_at)
       values ($1, $2, 'Login reparieren', $3, 'coding',
               now() - interval '1 hour')
       returning id`,
      [me.organizationId, me.workspaceId, me.userId],
    );
    await seedCloudAgent(db, me, { runStatus: "running" });

    // Act
    const listed = await repository.listWorkspaceSessions(me.workspaceId);
    const opened = await repository.getRecentWorkspaceState(
      me.workspaceId,
      "coding",
    );

    // Assert
    expect(listed.map((session) => session.id)).toEqual([code!.id]);
    expect(opened.sessionId).toBe(code!.id);
  });

  it("is where its approval in the inbox leads", async () => {
    // Arrange
    const agent = await seedCloudAgent(db, me, {
      runStatus: "waiting_for_approval",
    });
    await db.raw(
      `insert into osirus.approvals
         (organization_id, workspace_id, run_id, action, risk, status, expires_at)
       values ($1, $2, $3, 'git.deliver', 'high', 'requested',
               now() + interval '1 hour')`,
      [me.organizationId, me.workspaceId, agent.runId],
    );

    // Act
    const [pending] = await listApprovals(me, "pending");

    // Assert
    expect(pending).toMatchObject({
      session_id: agent.sessionId,
      cloud_agent_id: agent.id,
    });
  });
});
