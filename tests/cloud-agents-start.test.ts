import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

// Starting cloud agents and writing to them: the real library and the real
// start of a run against the real schema. The runs are created, not worked
// on: that is the coding arm's (cloud-agents-run.test.ts).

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

const { startCloudAgent, continueCloudAgent } =
  await import("../src/lib/cloud-agents/start");
const { loadCloudAgent } = await import("../src/lib/cloud-agents/store");

let db: TestDatabase;
let tenant: TestIdentity;

const user = { email: "cloud@example.test", emailVerified: true };
const settings = {
  permission: "autonomous",
  model: null,
  effort: null,
} as const;
const DEMO = { url: "osirus:demo", branch: "main" };

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  tenant = await db.seedTenant("cloud-agents");
  vi.stubGlobal("fetch", async () => {
    throw new Error("a start needs no network here");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function plan(name: string, identity = tenant) {
  await db.raw(
    `insert into osirus.billing_subscriptions
       (stripe_subscription_id, user_id, stripe_customer_id, plan, status)
     values ($1, $2, $3, $4, 'active')`,
    [`sub_${identity.userId}`, identity.userId, `cus_${identity.userId}`, name],
  );
}

function start(
  goal = "Vergleiche drei Anbieter und schreibe einen Bericht.",
  more: Partial<Parameters<typeof startCloudAgent>[0]> = {},
) {
  return startCloudAgent({
    identity: tenant,
    user,
    requestId: crypto.randomUUID(),
    goal,
    repository: null,
    settings,
    ...more,
  });
}

const write = (
  cloudAgentId: string,
  text: string,
  more: Partial<Parameters<typeof continueCloudAgent>[0]> = {},
) =>
  continueCloudAgent({
    identity: tenant,
    user,
    cloudAgentId,
    requestId: crypto.randomUUID(),
    text,
    ...more,
  });

async function started(result: Awaited<ReturnType<typeof start>>) {
  if (!result.ok) throw new Error(result.message);
  const [row] = await db.raw<{
    run_id: string;
    session_id: string;
    status: string;
  }>(
    `select c.run_id, c.session_id, r.status
       from osirus.cloud_agents c join osirus.runs r on r.id = c.run_id
      where c.id = $1::uuid`,
    [result.cloudAgentId],
  );
  return { ...result, runId: row!.run_id, sessionId: row!.session_id };
}

const end = (runId: string, status = "completed") =>
  db.raw(
    `update osirus.runs set status = $2, completed_at = now()
      where id = $1::uuid`,
    [runId, status],
  );

async function inputOf(runId: string) {
  const [row] = await db.raw<{ input: Record<string, unknown> | string }>(
    "select input from osirus.runs where id = $1::uuid",
    [runId],
  );
  return (
    typeof row!.input === "string" ? JSON.parse(row!.input) : row!.input
  ) as { surface: string; coding: Record<string, unknown> };
}

const agents = () =>
  db.raw<{ id: string }>(
    "select id from osirus.cloud_agents where user_id = $1::uuid",
    [tenant.userId],
  );

it("keeps every agent when its migration runs a second time", async () => {
  await plan("pro");
  const { cloudAgentId } = await started(await start());

  await db.pg.exec(
    readFileSync(
      join(process.cwd(), "db/migrations/049_cloud_agents.sql"),
      "utf8",
    ),
  );

  expect(await agents()).toEqual([{ id: cloudAgentId }]);
  expect((await start("Noch ein Auftrag.")).ok).toBe(true);
});

describe("starting a cloud agent", () => {
  it("creates a run on a computer of its own for a goal without a repository", async () => {
    // Arrange
    await plan("pro");

    // Act
    const agent = await started(
      await start("Rechne die Miete aus.\nMit Tabelle."),
    );

    // Assert
    expect(agent.work).toBeTypeOf("function");
    const input = await inputOf(agent.runId);
    expect(input).toMatchObject({
      surface: "coding",
      coding: {
        repository: "osirus:computer",
        branch: "main",
        permission: "autonomous",
      },
    });
    expect(await loadCloudAgent(tenant, agent.cloudAgentId)).toMatchObject({
      title: "Rechne die Miete aus",
      goal: "Rechne die Miete aus.\nMit Tabelle.",
      kind: "task",
      repository: null,
      branch: null,
      status: "starting",
      startedBy: { bot: false },
      demo: false,
      archived: false,
      runId: agent.runId,
      sessionId: agent.sessionId,
      settings: { permission: "autonomous" },
    });
    const [session] = await db.raw<{ title: string; cloud_agent: boolean }>(
      "select title, cloud_agent from osirus.sessions where id = $1::uuid",
      [agent.sessionId],
    );
    expect(session).toEqual({
      title: "Rechne die Miete aus",
      cloud_agent: true,
    });
  });

  it("works in the chosen repository and branch, with the person's settings", async () => {
    await plan("pro");

    const agent = await started(
      await start("Behebe die Tests.", {
        repository: DEMO,
        settings: { permission: "ask", model: null, effort: "hoch" },
      }),
    );

    expect((await inputOf(agent.runId)).coding).toMatchObject({
      repository: "osirus:demo",
      branch: "main",
      permission: "ask",
      effort: "hoch",
    });
    expect(await loadCloudAgent(tenant, agent.cloudAgentId)).toMatchObject({
      kind: "code",
      repository: "osirus:demo",
      settings: { permission: "ask", effort: "hoch" },
    });
  });

  it("starts one agent for one request, however often it is sent", async () => {
    await plan("pro");
    const requestId = crypto.randomUUID();

    const first = await start("Rechne.", { requestId });
    const second = await start("Rechne.", { requestId });

    expect(first).toMatchObject({ ok: true });
    expect(second).toEqual({
      ok: true,
      cloudAgentId: first.ok && first.cloudAgentId,
      work: null,
    });
    expect(await agents()).toHaveLength(1);
  });

  it("refuses more at once than the plan has, and says what helps", async () => {
    // Arrange
    await plan("pro");
    const first = await started(await start("Eins."));
    await start("Zwei.");
    await start("Drei.");

    // Act
    const fourth = await start("Vier.");

    // Assert
    expect(fourth).toMatchObject({
      ok: false,
      status: 409,
      error: "too_many_at_once",
    });
    expect(!fourth.ok && fourth.message).toBe(
      "In deinem Plan arbeiten bis zu 3 Cloud Agents gleichzeitig, und so viele sind gerade unterwegs. Warte, bis einer fertig ist, oder stoppe einen.",
    );
    expect(await agents()).toHaveLength(3);

    // One is done: there is room again.
    await end(first.runId);
    expect(await start("Vier.")).toMatchObject({ ok: true });
  });

  it("gives the last place to one of two starts in the same moment", async () => {
    await plan("pro");
    await start("Eins.");
    await start("Zwei.");

    const both = await Promise.all([start("Drei."), start("Vier.")]);

    expect(both.filter((result) => result.ok)).toHaveLength(1);
    expect(await agents()).toHaveLength(3);
  });

  it("leaves no agent behind when the run is refused, and says why", async () => {
    await plan("pro");

    const refused = await start("Behebe den Fehler.", {
      repository: { url: "https://github.com/acme/shop", branch: "main" },
    });

    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.message).toMatch(/GitHub/);
    expect(await agents()).toHaveLength(0);
    expect(await start("Eins.")).toMatchObject({ ok: true });
  });

  it("says when the budget is back once it is spent", async () => {
    // Arrange: a call that used up both windows of the plan
    await plan("pro");
    const spent = await started(await start("Eins."));
    await db.raw(
      `insert into osirus.model_calls
         (organization_id, workspace_id, run_id, provider, model, logical_role,
          status, estimated_cost_usd)
       select organization_id, workspace_id, id, 'p', 'm', 'STRONG',
              'completed', 10000
         from osirus.runs where id = $1::uuid`,
      [spent.runId],
    );

    // Act
    const refused = await start("Zwei.");

    // Assert
    expect(refused).toMatchObject({
      ok: false,
      status: 429,
      error: "quota_exhausted",
    });
    expect(!refused.ok && refused.message).toMatch(/aufgebraucht.*ab .* Uhr/);
    expect(await agents()).toHaveLength(1);
  });
});

describe("the free plan's demo", () => {
  it("is labelled, and one works at a time", async () => {
    const demo = await started(await start("Eins."));

    const second = await start("Zwei.");

    expect(await loadCloudAgent(tenant, demo.cloudAgentId)).toMatchObject({
      demo: true,
    });
    expect(second).toMatchObject({ ok: false, status: 409 });
    expect(!second.ok && second.message).toMatch(
      /^Dein Demo-Agent arbeitet noch\..*bezahlten Plan/,
    );
  });

  it("is there once in 24 hours, and says when the next one is", async () => {
    // Arrange: today's demo is done
    const demo = await started(await start("Eins."));
    await end(demo.runId);

    // Act
    const second = await start("Zwei.");

    // Assert
    expect(second).toMatchObject({
      ok: false,
      status: 429,
      error: "demo_used",
    });
    expect(!second.ok && second.message).toMatch(
      /^Deine Demo ist für heute verbraucht\. Die nächste kannst du ab \p{L}+,? (um )?\d\d:\d\d Uhr starten\./u,
    );

    // A day later there is another one.
    await db.raw(
      `update osirus.cloud_agents
          set created_at = now() - interval '24 hours 1 minute'
        where id = $1::uuid`,
      [demo.cloudAgentId],
    );
    expect(await start("Zwei.")).toMatchObject({ ok: true });
  });

  it("may be continued without counting as another one", async () => {
    const demo = await started(await start("Eins."));
    await end(demo.runId);

    const more = await write(demo.cloudAgentId, "Und noch als Tabelle.");

    expect(more).toMatchObject({ ok: true });
    expect(await loadCloudAgent(tenant, demo.cloudAgentId)).toMatchObject({
      demo: true,
    });
  });

  it("is over with a paid plan: the used day counts no more", async () => {
    const demo = await started(await start("Eins."));
    await end(demo.runId);
    await plan("pro");

    const next = await started(await start("Zwei."));

    expect(await loadCloudAgent(tenant, next.cloudAgentId)).toMatchObject({
      demo: false,
    });
  });
});

describe("writing to a cloud agent", () => {
  it("starts a further run in the same conversation, with the last settings", async () => {
    // Arrange
    await plan("pro");
    const agent = await started(
      await start("Behebe die Tests.", {
        repository: DEMO,
        settings: { permission: "accept-edits", model: null, effort: "hoch" },
      }),
    );
    await end(agent.runId);

    // Act
    const more = await started(
      await write(agent.cloudAgentId, "Schreib noch einen Test."),
    );

    // Assert
    expect(more.cloudAgentId).toBe(agent.cloudAgentId);
    expect(more.runId).not.toBe(agent.runId);
    expect(more.sessionId).toBe(agent.sessionId);
    expect((await inputOf(more.runId)).coding).toMatchObject({
      repository: "osirus:demo",
      permission: "accept-edits",
      effort: "hoch",
    });
    expect(await loadCloudAgent(tenant, agent.cloudAgentId)).toMatchObject({
      title: "Behebe die Tests",
      status: "starting",
      runId: more.runId,
    });
  });

  it("changes only the settings the person changes", async () => {
    await plan("pro");
    const agent = await started(await start("Eins."));
    await end(agent.runId);

    const more = await started(
      await write(agent.cloudAgentId, "Weiter.", {
        settings: { permission: "ask" },
      }),
    );

    expect((await inputOf(more.runId)).coding).toMatchObject({
      repository: "osirus:computer",
      permission: "ask",
    });
  });

  it("is refused while the agent works, and one request writes once", async () => {
    await plan("pro");
    const agent = await started(await start("Eins."));

    const early = await write(agent.cloudAgentId, "Weiter.");
    await end(agent.runId);
    const requestId = crypto.randomUUID();
    const first = await write(agent.cloudAgentId, "Weiter.", { requestId });
    const again = await write(agent.cloudAgentId, "Weiter.", { requestId });

    expect(early).toMatchObject({
      ok: false,
      status: 409,
      error: "still_working",
    });
    expect(first).toMatchObject({ ok: true });
    expect(again).toEqual({
      ok: true,
      cloudAgentId: agent.cloudAgentId,
      work: null,
    });
    const [runs] = await db.raw<{ count: number }>(
      "select count(*)::int as count from osirus.runs where session_id = $1::uuid",
      [agent.sessionId],
    );
    expect(runs!.count).toBe(2);
  });

  it("needs a free place as a new agent does", async () => {
    await plan("pro");
    const done = await started(await start("Eins."));
    await end(done.runId);
    await start("Zwei.");
    await start("Drei.");
    await start("Vier.");

    expect(await write(done.cloudAgentId, "Weiter.")).toMatchObject({
      ok: false,
      status: 409,
      error: "too_many_at_once",
    });
  });

  it("brings an archived agent back", async () => {
    await plan("pro");
    const agent = await started(await start("Eins."));
    await end(agent.runId);
    await db.raw(
      "update osirus.cloud_agents set archived_at = now() where id = $1::uuid",
      [agent.cloudAgentId],
    );

    await write(agent.cloudAgentId, "Weiter.");

    expect(await loadCloudAgent(tenant, agent.cloudAgentId)).toMatchObject({
      archived: false,
    });
  });

  it("starts an agent whose first start broke off", async () => {
    // Arrange: the place was taken, then the function was gone
    await plan("pro");
    const agent = await started(await start("Eins."));
    await db.raw(
      `update osirus.cloud_agents
          set run_id = null, session_id = null,
              starting_since = now() - interval '6 minutes'
        where id = $1::uuid`,
      [agent.cloudAgentId],
    );
    expect(await loadCloudAgent(tenant, agent.cloudAgentId)).toMatchObject({
      status: "failed",
      runId: null,
    });

    // Act
    const again = await write(agent.cloudAgentId, "Eins.");

    // Assert
    expect(again).toMatchObject({ ok: true });
    expect(await loadCloudAgent(tenant, agent.cloudAgentId)).toMatchObject({
      status: "starting",
    });
  });

  it("does not reach another person's agent, a colleague's included", async () => {
    // Arrange: a colleague in the same workspace, and a stranger
    await plan("pro");
    const agent = await started(await start("Eins."));
    await end(agent.runId);
    const colleague = await db.seedTenant("colleague");
    await db.raw(
      `insert into osirus.organization_memberships (organization_id, user_id, role)
       values ($1, $2, 'member')`,
      [tenant.organizationId, colleague.userId],
    );
    await db.raw(
      `insert into osirus.workspace_memberships
         (workspace_id, organization_id, user_id, role)
       values ($1, $2, $3, 'editor')`,
      [tenant.workspaceId, tenant.organizationId, colleague.userId],
    );
    const inTheWorkspace = { ...tenant, userId: colleague.userId };

    // Act
    const theirs = await write(agent.cloudAgentId, "Weiter.", {
      identity: inTheWorkspace,
    });

    // Assert
    expect(theirs).toMatchObject({ ok: false, status: 404 });
    expect(await loadCloudAgent(inTheWorkspace, agent.cloudAgentId)).toBeNull();
    expect(await loadCloudAgent(colleague, agent.cloudAgentId)).toBeNull();
  });
});
