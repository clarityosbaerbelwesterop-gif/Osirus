import {
  afterAll,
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
import {
  seedCloudAgent,
  seedColleague,
  type SeedCloudAgent,
} from "./helpers/cloud-agents";
import type {
  CloudAgentDetail,
  CloudAgentList,
} from "../src/lib/cloud-agents/types";

// The routes of the Cloud Agents page against the real schema. Only the
// sign-in and the platform's "after the response" are stand-ins.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  user: null as { id: string; email: string; name: string } | null,
  identity: null as TestIdentity | null,
  later: [] as Array<() => Promise<void>>,
  ticks: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({
  after: (work: () => Promise<void>) => {
    holder.later.push(work);
  },
}));
vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("@/lib/auth/server", () => ({
  requireAuthConfiguration: () => undefined,
  auth: {
    getSession: async () => ({
      data: holder.user ? { user: holder.user } : null,
    }),
  },
}));
vi.mock("@/lib/auth/bootstrap", () => ({
  bootstrapProductIdentity: async () => holder.identity,
}));
vi.mock("../src/lib/intelligence/production/operator", () => ({
  triggerTick: async () => {
    holder.ticks += 1;
    return true;
  },
}));

const list = await import("../src/app/api/cloud-agents/route");
const one = await import("../src/app/api/cloud-agents/[cloudAgentId]/route");
const followUp =
  await import("../src/app/api/cloud-agents/[cloudAgentId]/follow-up/route");
const stop =
  await import("../src/app/api/cloud-agents/[cloudAgentId]/stop/route");
const file =
  await import("../src/app/api/cloud-agents/[cloudAgentId]/files/[fileId]/route");
const approval =
  await import("../src/app/api/runtime/[runId]/approvals/[approvalId]/route");

let db: TestDatabase;
let tenant: TestIdentity;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  tenant = await db.seedTenant("routes");
  signIn(tenant);
  holder.later = [];
  holder.ticks = 0;
  await plan(tenant);
});

function signIn(identity: TestIdentity | null) {
  holder.identity = identity;
  holder.user = identity
    ? { id: identity.userId, email: "cloud@example.test", name: "C" }
    : null;
}

const plan = (identity: TestIdentity, name = "pro") =>
  db.raw(
    `insert into osirus.billing_subscriptions
       (stripe_subscription_id, user_id, stripe_customer_id, plan, status)
     values ($1, $2, $3, $4, 'active')`,
    [`sub_${identity.userId}`, identity.userId, `cus_${identity.userId}`, name],
  );

const seed = (input?: SeedCloudAgent, identity = tenant) =>
  seedCloudAgent(db, identity, input);

function request(path: string, method = "GET", body?: unknown, origin = true) {
  return new Request(`https://osirus.test${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(origin ? { origin: "https://osirus.test" } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const of = <T extends Record<string, string>>(params: T) => ({
  params: Promise.resolve(params),
});

async function read<T = { error: string; message: string }>(
  response: Response,
) {
  return { status: response.status, body: (await response.json()) as T };
}

const start = (body: Record<string, unknown> = {}) =>
  list.POST(
    request("/api/cloud-agents", "POST", {
      requestId: crypto.randomUUID(),
      goal: "Rechne die Miete aus.",
      ...body,
    }),
  );
const listed = async (query = "") =>
  (
    await read<CloudAgentList>(
      await list.GET(request(`/api/cloud-agents${query}`)),
    )
  ).body;
const detail = (id: string) =>
  one.GET(request(`/api/cloud-agents/${id}`), of({ cloudAgentId: id }));
const change = (id: string, body: unknown) =>
  one.PATCH(
    request(`/api/cloud-agents/${id}`, "PATCH", body),
    of({ cloudAgentId: id }),
  );
const write = (id: string, body: Record<string, unknown> = {}) =>
  followUp.POST(
    request(`/api/cloud-agents/${id}/follow-up`, "POST", {
      requestId: crypto.randomUUID(),
      text: "Und als Tabelle.",
      ...body,
    }),
    of({ cloudAgentId: id }),
  );
const stopIt = (id: string) =>
  stop.POST(
    request(`/api/cloud-agents/${id}/stop`, "POST"),
    of({ cloudAgentId: id }),
  );
const download = (id: string, fileId: string) =>
  file.GET(
    request(`/api/cloud-agents/${id}/files/${fileId}`),
    of({ cloudAgentId: id, fileId }),
  );

/** A stage of a run whose last attempt had trouble. */
async function failStage(
  runId: string,
  ordinal: number,
  status: string,
  failureClass: string,
) {
  await db.raw(
    `with stage as (
       insert into osirus.run_stages (run_id, ordinal, name, capability, status)
       values ($1, $2, 'Work', 'coding', $3) returning id, run_id
     )
     insert into osirus.run_attempts
       (run_id, stage_id, attempt_number, worker_kind, status, failure_class,
        started_at)
     select run_id, id, 1, 'agent', 'failed', $4, now() from stage`,
    [runId, ordinal, status, failureClass],
  );
}

async function seedFile(
  agent: { id: string; runId: string | null },
  path: string,
  content: string,
  mediaType = "text/markdown",
) {
  const [row] = await db.raw<{ id: string }>(
    `insert into osirus.cloud_agent_files
       (organization_id, workspace_id, user_id, cloud_agent_id, run_id, role,
        path, media_type, bytes, content_base64)
     values ($1, $2, $3, $4, $5, 'file', $6, $7, $8, $9)
     returning id`,
    [
      tenant.organizationId,
      tenant.workspaceId,
      tenant.userId,
      agent.id,
      agent.runId,
      path,
      mediaType,
      Buffer.byteLength(content),
      Buffer.from(content).toString("base64"),
    ],
  );
  return row!.id;
}

const statusOf = async (runId: string | null) =>
  (
    await db.raw<{ status: string }>(
      "select status from osirus.runs where id = $1::uuid",
      [runId],
    )
  )[0]!.status;

describe("who may use the routes", () => {
  it("tells a signed-out visitor to sign in", async () => {
    signIn(null);

    const answers = await Promise.all([
      read(await list.GET(request("/api/cloud-agents"))),
      read(await start()),
      read(await detail(crypto.randomUUID())),
      read(await stopIt(crypto.randomUUID())),
      read(await write(crypto.randomUUID())),
    ]);

    for (const { status, body } of answers) {
      expect(status).toBe(401);
      expect(body.message).toMatch(/Melde dich an/);
    }
  });

  it("does not take a start from another site", async () => {
    const response = await list.POST(
      request(
        "/api/cloud-agents",
        "POST",
        { requestId: crypto.randomUUID(), goal: "Rechne." },
        false,
      ),
    );

    expect(response.status).toBe(403);
    expect((await listed()).agents).toHaveLength(0);
  });

  it("hides one person's agents from everyone else, colleagues included", async () => {
    // Arrange
    const agent = await seed({ runStatus: "completed" });
    const fileId = await seedFile(agent, "bericht.md", "# Bericht");
    const working = await seed({ title: "Meiner" });
    const colleague = await seedColleague(db, tenant);
    await plan(colleague);
    signIn(colleague);

    // Act
    const theirList = await listed();
    const answers = [
      await detail(agent.id),
      await change(agent.id, { title: "Neu", archived: true }),
      await write(agent.id),
      await stopIt(working.id),
      await download(agent.id, fileId),
    ];

    // Assert
    expect(theirList.agents).toHaveLength(0);
    expect(theirList.counts.all).toBe(0);
    for (const answer of answers) expect(answer.status).toBe(404);
    expect(await statusOf(working.runId)).toBe("running");
    signIn(tenant);
    expect((await listed()).agents.map((item) => item.title).sort()).toEqual([
      "Meiner",
      "Preise vergleichen",
    ]);
  });

  it("answers an address that is no agent's like a missing one", async () => {
    const { status, body } = await read(await detail("not-an-id"));

    expect(status).toBe(404);
    expect(body.message).toBe("Diesen Cloud Agent gibt es nicht mehr.");
  });
});

describe("starting from the page", () => {
  it("answers at once and works on after the response", async () => {
    const { status, body } = await read<{ id: string }>(await start());

    expect(status).toBe(201);
    expect(holder.later).toHaveLength(1);
    const shown = await read<{ agent: CloudAgentDetail }>(
      await detail(body.id),
    );
    expect(shown.body.agent).toMatchObject({
      title: "Rechne die Miete aus",
      status: "starting",
      permission: "ask",
      problem: null,
    });
  });

  it("starts nothing for a goal without text, and says so", async () => {
    const { status, body } = await read(await start({ goal: "   " }));

    expect(status).toBe(400);
    expect(body.message).toMatch(/Eingabe/);
    expect(holder.later).toHaveLength(0);
  });

  it("says that a text of more than 20,000 characters is too long", async () => {
    const { status, body } = await read(
      await start({ goal: "ä".repeat(60_000) }),
    );

    expect(status).toBe(413);
    expect(body.message).toMatch(/20\.000 Zeichen/);
  });

  it("passes the limit's refusal on with its words", async () => {
    await seed();
    await seed();
    await seed();

    const { status, body } = await read(await start());

    expect(status).toBe(409);
    expect(body.message).toMatch(/bis zu 3 Cloud Agents gleichzeitig/);
    expect(holder.later).toHaveLength(0);
  });

  it("slows down a page that starts one after the other", async () => {
    await plan(await db.seedTenant("other"));
    for (let index = 0; index < 6; index += 1) await start({ goal: " " });

    // Refused inputs do not count; six real ones do.
    const answers: number[] = [];
    for (let index = 0; index < 7; index += 1)
      answers.push((await start()).status);

    expect(answers.at(-1)).toBe(429);
  });
});

describe("the list", () => {
  it("shows each agent's state, last step and how it ended, those at work first", async () => {
    // Arrange
    const waiting = await seed({
      title: "Wartet",
      kind: "code",
      repository: "https://github.com/acme/shop",
      branch: "main",
      runStatus: "waiting_for_approval",
      minutesAgo: 30,
    });
    await db.raw(
      `insert into osirus.approvals
         (organization_id, workspace_id, run_id, action, risk, status, request)
       values ($1, $2, $3, 'tool', 'high', 'requested', $4::jsonb)`,
      [
        tenant.organizationId,
        tenant.workspaceId,
        waiting.runId,
        JSON.stringify({
          toolId: "git.deliver",
          title: "Deliver as a pull request",
        }),
      ],
    );
    await seed({ title: "Läuft", step: "Liest drei Seiten", minutesAgo: 5 });
    await seed({ title: "Fertig", runStatus: "completed", minutesAgo: 60 });
    await seed({ title: "Kaputt", runStatus: "failed", minutesAgo: 90 });
    await seed({ title: "Gestoppt", runStatus: "cancelled", minutesAgo: 120 });
    await seed({ title: "Weg", runStatus: "completed", archived: true });

    // Act
    const all = await listed();

    // Assert
    expect(all.agents.map((agent) => [agent.title, agent.status])).toEqual([
      ["Läuft", "working"],
      ["Wartet", "waiting"],
      ["Fertig", "done"],
      ["Kaputt", "failed"],
      ["Gestoppt", "stopped"],
    ]);
    expect(all.agents[0]).toMatchObject({
      activity: "Liest drei Seiten",
      endedAt: null,
      startedBy: { bot: false },
    });
    expect(all.agents[1]!.activity).toBe("Branch zu GitHub pushen");
    const done = all.agents[2]!;
    expect(
      new Date(done.endedAt!).getTime() - new Date(done.startedAt).getTime(),
    ).toBe(4 * 60_000);
    expect(all.counts).toEqual({ all: 5, active: 2, done: 3, archive: 1 });
    expect(all.room).toEqual({
      atOnce: 3,
      atWork: 2,
      demo: false,
      demoFreeAt: null,
    });
    expect(all.more).toBe(false);
  });

  it("says what came of an agent that is done, and why another one failed", async () => {
    // Arrange: the run's own report comes after the answer, and an earlier
    // step failed before the one that ended the run.
    const done = await seed({
      runStatus: "completed",
      step: "Datei geschrieben",
      answer: "**Fertig.** Anbieter B ist am günstigsten.\n\n- A: 40 €",
      minutesAgo: 10,
    });
    await db.raw(
      `insert into osirus.messages
         (organization_id, workspace_id, session_id, run_id, role, content,
          created_at)
       values ($1, $2, $3, $4, 'assistant', $5, now() + interval '1 minute')`,
      [
        tenant.organizationId,
        tenant.workspaceId,
        done.sessionId,
        done.runId,
        "### Abschlussbericht\n\n- 1 Datei geändert",
      ],
    );
    const failed = await seed({
      runStatus: "failed",
      step: "Repository gelesen",
      minutesAgo: 20,
    });
    await failStage(failed.runId!, 0, "completed", "timeout");
    await failStage(failed.runId!, 1, "failed", "workspace_unavailable");

    // Act
    const { agents } = await listed();

    // Assert
    expect(agents.map((agent) => agent.activity)).toEqual([
      "Fertig. Anbieter B ist am günstigsten.",
      "Die Arbeitsumgebung ließ sich nicht öffnen. Starte die Aufgabe noch einmal.",
    ]);
  });

  it("filters by what is active, done and archived", async () => {
    await seed({ title: "Läuft" });
    await seed({ title: "Fertig", runStatus: "completed" });
    await seed({ title: "Weg", runStatus: "completed", archived: true });

    const titles = async (view: string) =>
      (await listed(`?view=${view}`)).agents.map((agent) => agent.title);

    expect(await titles("active")).toEqual(["Läuft"]);
    expect(await titles("done")).toEqual(["Fertig"]);
    expect(await titles("archive")).toEqual(["Weg"]);
    expect(await titles("all")).toEqual(["Läuft", "Fertig"]);
  });

  it("goes on behind the last one shown", async () => {
    for (let index = 0; index < 52; index += 1)
      await seed({
        title: `Nr. ${index}`,
        runStatus: "completed",
        minutesAgo: index + 1,
      });

    const first = await listed();
    const rest = await listed(
      `?before=${encodeURIComponent(first.agents.at(-1)!.startedAt)}`,
    );

    expect(first.agents).toHaveLength(50);
    expect(first.more).toBe(true);
    expect(rest.agents.map((agent) => agent.title)).toEqual([
      "Nr. 50",
      "Nr. 51",
    ]);
    expect(rest.more).toBe(false);
  });

  it("tells the free plan that its demo is used, and until when", async () => {
    await db.raw(
      "delete from osirus.billing_subscriptions where user_id = $1",
      [tenant.userId],
    );
    await seed({ runStatus: "completed", demo: true, minutesAgo: 60 });

    const { room } = await listed();

    expect(room).toMatchObject({ atOnce: 1, demo: true });
    const hours =
      (new Date(room.demoFreeAt!).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(22.9);
    expect(hours).toBeLessThan(23.1);
  });
});

describe("one agent", () => {
  it("comes with its conversation, in the person's own words, and its files", async () => {
    // Arrange
    const agent = await seed({
      kind: "code",
      repository: "https://github.com/acme/shop",
      branch: "main",
      goal: "Behebe den Fehler.\nhttps://github.com/acme/shop\nmain",
      runStatus: "completed",
      answer: "Der Fehler ist behoben.",
    });
    await seedFile(agent, "bericht.md", "# Bericht");

    // Act
    const { body } = await read<{ agent: CloudAgentDetail }>(
      await detail(agent.id),
    );

    // Assert
    expect(
      body.agent.messages.map(({ role, content, runId }) => ({
        role,
        content,
        runId,
      })),
    ).toEqual([
      { role: "user", content: "Behebe den Fehler.", runId: agent.runId },
      {
        role: "assistant",
        content: "Der Fehler ist behoben.",
        runId: agent.runId,
      },
    ]);
    expect(body.agent.files).toEqual([
      {
        id: expect.any(String),
        path: "bericht.md",
        mediaType: "text/markdown",
        bytes: 9,
        changes: false,
      },
    ]);
    const days =
      (new Date(body.agent.filesUntil!).getTime() - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(30);
    // What only the server needs stays there.
    expect(Object.keys(body.agent)).not.toContain("requestId");
    expect(Object.keys(body.agent)).not.toContain("pullRequestBranch");
  });

  it("says in words that a start broke off", async () => {
    const agent = await seed({ runStatus: null });

    const { body } = await read<{ agent: CloudAgentDetail }>(
      await detail(agent.id),
    );

    expect(body.agent.status).toBe("failed");
    expect(body.agent.problem).toMatch(/Versuch es noch einmal/);
  });

  it("is renamed together with its conversation", async () => {
    const agent = await seed({ runStatus: "completed" });

    const response = await change(agent.id, { title: "  Mietrechner " });

    expect(response.status).toBe(200);
    expect((await listed()).agents[0]!.title).toBe("Mietrechner");
    const [session] = await db.raw<{ title: string }>(
      "select title from osirus.sessions where id = $1::uuid",
      [agent.sessionId],
    );
    expect(session!.title).toBe("Mietrechner");
  });

  it("goes into the archive and back once it is done", async () => {
    const agent = await seed({ runStatus: "failed" });

    await change(agent.id, { archived: true });
    const archived = await listed("?view=archive");
    await change(agent.id, { archived: false });
    const back = await listed();

    expect(archived.agents[0]).toMatchObject({ id: agent.id, archived: true });
    expect(back.agents[0]).toMatchObject({ id: agent.id, archived: false });
  });

  it("is not archived while it works", async () => {
    const agent = await seed();

    const { status, body } = await read(
      await change(agent.id, { archived: true }),
    );

    expect(status).toBe(409);
    expect(body.message).toMatch(/Stoppe ihn zuerst/);
    expect((await listed("?view=archive")).agents).toHaveLength(0);
  });

  it("is written to again once it is done", async () => {
    const agent = await seed({ runStatus: "completed" });

    const answer = await write(agent.id, { permission: "ask" });

    expect(answer.status).toBe(201);
    expect(holder.later).toHaveLength(1);
    const { body } = await read<{ agent: CloudAgentDetail }>(
      await detail(agent.id),
    );
    expect(body.agent).toMatchObject({ status: "starting", permission: "ask" });
    expect(body.agent.messages.at(-1)).toMatchObject({
      role: "user",
      content: "Und als Tabelle.",
    });
  });
});

describe("stopping", () => {
  it("ends a run nobody is driving at once", async () => {
    const agent = await seed();

    const { status, body } = await read<{ outcome: string }>(
      await stopIt(agent.id),
    );

    expect(status).toBe(200);
    expect(body.outcome).toBe("stopped");
    expect(await statusOf(agent.runId)).toBe("cancelled");
    expect((await listed()).agents[0]!.status).toBe("stopped");
  });

  it("asks a worker that holds the run to stop, and shows that it is stopping", async () => {
    // Arrange: a stage somebody is working on right now
    const agent = await seed();
    const [stage] = await db.raw<{ id: string }>(
      `insert into osirus.run_stages (run_id, ordinal, name, capability, status)
       values ($1, 0, 'answer', 'coding', 'running') returning id`,
      [agent.runId],
    );
    await db.raw(
      `insert into osirus.run_attempts
         (run_id, stage_id, attempt_number, worker_kind, status, lease_owner,
          lease_token, lease_expires_at, started_at)
       values ($1, $2, 1, 'inline', 'running', 'worker-1', gen_random_uuid(),
               now() + interval '1 minute', now())`,
      [agent.runId, stage!.id],
    );

    // Act
    const { body } = await read<{ outcome: string }>(await stopIt(agent.id));

    // Assert
    expect(body.outcome).toBe("stopping");
    expect((await listed()).agents[0]!.status).toBe("stopping");
  });

  it("says that an agent that is done does not work any more", async () => {
    const agent = await seed({ runStatus: "completed" });

    const { status, body } = await read(await stopIt(agent.id));

    expect(status).toBe(409);
    expect(body.message).toBe("Er arbeitet nicht mehr.");
    expect(await statusOf(agent.runId)).toBe("completed");
  });
});

describe("a decision given on another page", () => {
  /** An agent that stopped at a call until its person decides. */
  async function asking() {
    const agent = await seed({ runStatus: "waiting_for_approval" });
    const [row] = await db.raw<{ id: string }>(
      `with stage as (
         insert into osirus.run_stages (run_id, ordinal, name, capability, status)
         values ($3, 0, 'Work', 'coding', 'waiting') returning id
       )
       insert into osirus.approvals
         (organization_id, workspace_id, run_id, stage_id, action, risk, status,
          request)
       select $1, $2, $3, id, 'workspace.run', 'medium', 'requested', '{}'
         from stage
       returning id`,
      [tenant.organizationId, tenant.workspaceId, agent.runId],
    );
    return { ...agent, approvalId: row!.id };
  }
  const decide = (runId: string, approvalId: string) =>
    approval.POST(
      request(`/api/runtime/${runId}/approvals/${approvalId}`, "POST", {
        decision: "approved",
      }),
      of({ runId, approvalId }),
    );

  it("lets the agent go on, though its own page is closed", async () => {
    const agent = await asking();

    const answer = await decide(agent.runId!, agent.approvalId);
    for (const work of holder.later) await work();

    expect(answer.status).toBe(200);
    expect(holder.ticks).toBe(1);
  });

  it("starts nothing for a request that was decided before", async () => {
    const agent = await asking();
    await decide(agent.runId!, agent.approvalId);
    holder.later = [];

    const again = await decide(agent.runId!, agent.approvalId);

    expect(again.status).toBe(404);
    expect(holder.later).toEqual([]);
  });
});

describe("downloading what an agent left", () => {
  it("hands out the file, never as a page", async () => {
    const agent = await seed({ runStatus: "completed" });
    const fileId = await seedFile(
      agent,
      "ausgabe/seite.html",
      "<script>alert(1)</script>",
      "text/html",
    );

    const response = await download(agent.id, fileId);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<script>alert(1)</script>");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="seite\.html"/,
    );
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("works for a name in any script", async () => {
    const agent = await seed({ runStatus: "completed" });
    const fileId = await seedFile(agent, "Łódź 報告.md", "# Bericht");

    const response = await download(agent.id, fileId);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain(
      `filename*=UTF-8''${encodeURIComponent("Łódź 報告.md")}`,
    );
  });

  it("says that a file is gone", async () => {
    const agent = await seed({ runStatus: "completed" });

    const { status, body } = await read(
      await download(agent.id, crypto.randomUUID()),
    );

    expect(status).toBe(404);
    expect(body.message).toBe("Diese Datei gibt es nicht mehr.");
  });
});
