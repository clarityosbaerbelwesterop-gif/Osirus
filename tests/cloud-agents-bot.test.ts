import { randomBytes } from "node:crypto";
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
import { seedCloudAgent, type SeedCloudAgent } from "./helpers/cloud-agents";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

// A bot hands work to a cloud agent: from the person's message through the
// chat's own routes to the card, the start, and the one message in the bot's
// room when it is over. The database is real; the models, GitHub, the
// sign-in and the work of the run itself are stand-ins.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  user: null as { id: string; email: string; name: string } | null,
  identity: null as TestIdentity | null,
  later: [] as Array<() => unknown>,
  driven: [] as string[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({
  after: (work: () => unknown) => {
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
  triggerTick: async () => true,
}));
// The run is created for real; working on it is another test's subject.
vi.mock("../src/lib/runtime/executor", async (original) => ({
  ...(await original<typeof import("../src/lib/runtime/executor")>()),
  executeRuntimeRun: async (input: { runId: string }) => {
    holder.driven.push(input.runId);
  },
}));

process.env.OSIRUS_CONNECTOR_KEY = randomBytes(32).toString("hex");
const { env } = await import("../src/lib/env");
env.OSIRUS_CONNECTOR_KEY = process.env.OSIRUS_CONNECTOR_KEY;

const { POST: chat } = await import("../src/app/api/chat/stream/route");
const { POST: decide } = await import("../src/app/api/chat/tool/route");
const { createAgent, deleteAgent } = await import("../src/lib/agents/store");
const { WORK_LIMITS } = await import("../src/lib/agents/bot-tool-plan");
const { listCloudAgents } = await import("../src/lib/cloud-agents/store");
const { settleCloudAgentRun, settleEndedCloudAgents } =
  await import("../src/lib/cloud-agents/settle");
const { connectGithub } = await import("../src/lib/connectors/github");
const { resetAnswerCache } = await import("../src/lib/gateway/cache");
const { resetGatewayModelCache } = await import("../src/lib/gateway/models");
const { chatContext, createChatSession, loadChatThread, saveChatMessage } =
  await import("../src/lib/gateway/threads");
const { listNotifications, unreadBotMessages } =
  await import("../src/lib/product/notifications");
const { parseSessionSurface, sessionHref } =
  await import("../src/lib/product/surfaces");

const HOLD_MS = WORK_LIMITS.holdMs;
const MODEL = "openrouter:openai/gpt-5";

let db: TestDatabase;
let me: TestIdentity;
let bot: { id: string };
/** What the planner answers for "Cloud Agent starten"; null: no tool. */
let proposal: Record<string, unknown> | null;
/** Every question a model was asked, planner and answers. */
let asked: string[];

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);

afterAll(async () => {
  WORK_LIMITS.holdMs = HOLD_MS;
  await db?.close();
});

beforeEach(async () => {
  me = await db.seedTenant("cloud-bot");
  holder.identity = me;
  holder.user = { id: me.userId, email: "cloud@example.test", name: "C" };
  holder.later = [];
  holder.driven = [];
  WORK_LIMITS.holdMs = 0;
  proposal = {
    goal: "Behebe den Fehler beim Login. Die Tests müssen danach grün sein.",
    repository: "Shop",
    branch: null,
  };
  asked = [];
  process.env.OPENROUTER_API_KEY = "or-test-key";
  resetAnswerCache();
  resetGatewayModelCache();
  vi.stubGlobal("fetch", outside);
  await db.raw(
    `insert into osirus.billing_subscriptions
       (stripe_subscription_id, user_id, stripe_customer_id, plan, status)
     values ($1, $2, $3, 'pro', 'active')`,
    [`sub_${me.userId}`, me.userId, `cus_${me.userId}`],
  );
  bot = (await createAgent({
    identity: me as never,
    name: "Mia",
    systemPrompt: "Du hilfst.",
    modelId: MODEL,
  })) as { id: string };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.OPENROUTER_API_KEY;
});

const repository = (owner: string, name: string, branch = "develop") => ({
  name,
  private: true,
  default_branch: branch,
  owner: { login: owner },
});

/** The model provider and GitHub, as far as this needs them. */
async function outside(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(String(input));
  if (url.host === "api.github.com") {
    if (url.pathname === "/user") return Response.json({ login: "anna" });
    if (url.pathname === "/user/repos")
      return Response.json([
        repository("anna", "shop"),
        repository("anna", "blog", "main"),
      ]);
    if (url.pathname.endsWith("/branches"))
      return Response.json([{ name: "develop" }, { name: "main" }]);
    return new Response("{}", { status: 404 });
  }
  if (url.pathname.endsWith("/models"))
    return Response.json({
      data: [
        {
          id: "openai/gpt-5",
          pricing: { prompt: "0.00000125", completion: "0.00001" },
        },
      ],
    });
  const { messages } = JSON.parse(String(init?.body)) as {
    messages: Array<{ content: unknown }>;
  };
  const text = messages
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : JSON.stringify(message.content),
    )
    .join("\n");
  asked.push(text);
  const alias = /- (t\d+) \[handelt\]: Cloud Agent starten/.exec(text)?.[1];
  const reply = alias
    ? JSON.stringify({
        calls: proposal
          ? [{ tool: alias, arguments: proposal, reason: "Behebt den Login" }]
          : [],
      })
    : "Alles klar.";
  return new Response(
    [
      { choices: [{ delta: { content: reply } }] },
      { choices: [], usage: { prompt_tokens: 40, completion_tokens: 8 } },
    ]
      .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
      .join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );
}

const post = (path: string, body: unknown) =>
  new Request(`https://osirus.test${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://osirus.test",
    },
    body: JSON.stringify(body),
  });

type Action = {
  id: string;
  label: string;
  arguments: Record<string, unknown>;
  status: string;
  error: string | null;
};
type Card = {
  sessionId: string;
  messageId: string;
  bundleId: string;
  action: Action;
};

/** Writes to the bot; the frames of its answer. */
async function write(message: string, more: Record<string, unknown> = {}) {
  const response = await chat(
    post("/api/chat/stream", { message, botId: bot.id, ...more }),
  );
  expect(response.status).toBe(200);
  return (await response.text())
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("data: "))
    .map((chunk) => JSON.parse(chunk.slice(6)) as Record<string, unknown>);
}

const connect = () =>
  connectGithub(me, {
    token: `github_pat_${"a".repeat(40)}`,
    scopes: ["repo:write"],
  });

/** The card for a coding task in the connected repository. */
async function card(message = "Behebe den Fehler beim Login im Shop") {
  await connect();
  const frames = await write(message);
  const shown = frames.find((frame) => frame.type === "tool_bundle") as {
    messageId: string;
    bundle: { id: string; actions: Action[] };
  };
  return {
    sessionId: String(frames[0]!.sessionId),
    messageId: shown.messageId,
    bundleId: shown.bundle.id,
    action: shown.bundle.actions[0]!,
  };
}

async function answer(
  { sessionId, messageId, bundleId, action }: Card,
  approve: boolean,
  input?: Record<string, unknown>,
) {
  const response = await decide(
    post("/api/chat/tool", {
      sessionId,
      messageId,
      bundleId,
      decisions: [
        { id: action.id, approve, ...(input ? { arguments: input } : {}) },
      ],
    }),
  );
  const { bundle } = (await response.json()) as {
    bundle: { status: string; actions: Action[] };
  };
  return { status: bundle.status, action: bundle.actions[0]! };
}

const agents = () =>
  db.raw<{
    id: string;
    started_by: string;
    request_id: string;
    agent_id: string;
    bot_session_id: string;
    goal: string;
    repository: string | null;
    branch: string | null;
    coding: Record<string, unknown> | null;
    run_id: string | null;
  }>(
    `select c.id, c.started_by, c.request_id, c.agent_id, c.bot_session_id, c.goal,
            c.repository, c.branch, c.run_id, r.input -> 'coding' as coding
       from osirus.cloud_agents c left join osirus.runs r on r.id = c.run_id
      where c.user_id = $1 order by c.created_at`,
    [me.userId],
  );

describe("a bot proposes a cloud agent", () => {
  it("shows goal, repository and branch on a card and starts nothing", async () => {
    // Act: the person never says "cloud agent"
    const { action } = await card();

    // Assert: the repository by its real name, and the branch it starts from
    expect(action).toMatchObject({
      label: "Cloud Agent starten",
      status: "pending",
      arguments: {
        goal: "Behebe den Fehler beim Login. Die Tests müssen danach grün sein.",
        repository: "anna/shop",
        branch: "develop",
        withoutAsking: false,
      },
    });
    expect(await agents()).toEqual([]);
    expect(holder.driven).toEqual([]);
  });

  it("shows only the goal for work on a computer of its own", async () => {
    proposal = { goal: "Vergleiche zehn Anbieter und schreib einen Bericht." };
    const frames = await write(
      "Vergleiche zehn Anbieter und schreib einen Bericht",
    );
    expect(frames.find((frame) => frame.type === "tool_bundle")).toMatchObject({
      bundle: { actions: [{ arguments: proposal }] },
    });
  });

  it("labels the demo on the free plan", async () => {
    await db.raw(
      "delete from osirus.billing_subscriptions where user_id = $1",
      [me.userId],
    );
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) =>
      String(url).endsWith("/models")
        ? Response.json({
            data: [
              {
                id: "qwen/qwen3:free",
                pricing: { prompt: "0", completion: "0" },
              },
            ],
          })
        : outside(url, init),
    );
    const { action } = await card();
    expect(action.label).toBe("Cloud Agent starten (Demo)");
  });

  it("puts nothing on a card it could not start, and tells the bot why", async () => {
    // Arrange: a repository that is not in the person's connection
    await connect();
    proposal = { goal: "Behebe den Login", repository: "fremd/geheim" };

    // Act
    const frames = await write("Behebe den Login in fremd/geheim");

    // Assert
    expect(frames.some((frame) => frame.type === "tool_bundle")).toBe(false);
    expect(frames.at(-1)).toMatchObject({ type: "done" });
    expect(asked.at(-1)).toContain(
      "„fremd/geheim“ gehört nicht zu deiner GitHub-Verbindung.",
    );
  });

  it("says that GitHub is not connected instead of failing after the approval", async () => {
    const frames = await write("Behebe den Fehler beim Login im Shop");
    expect(frames.some((frame) => frame.type === "tool_bundle")).toBe(false);
    expect(asked.at(-1)).toContain("GitHub ist noch nicht verbunden.");
  });

  it("understands a short yes to its own offer", async () => {
    // Arrange: the bot asked, in a room of its own
    await connect();
    const sessionId = await createChatSession(me as never, {
      title: "Shop",
      surface: "bot",
    });
    for (const [role, content] of [
      ["user", "Der Login im Shop ist kaputt."],
      ["assistant", "Soll ein Cloud Agent das im Shop beheben?"],
    ] as const)
      await saveChatMessage(me as never, {
        sessionId,
        role,
        content,
        metadata: { surface: "ai", botId: bot.id },
      });

    // Act: a word that is small talk anywhere else
    const frames = await write("Ok", { sessionId });

    // Assert
    expect(asked[0]).toContain("Der Login im Shop ist kaputt.");
    expect(frames.some((frame) => frame.type === "tool_bundle")).toBe(true);
  });
});

describe("the person's answer to the card", () => {
  it("starts exactly what was shown, with the bot as its origin", async () => {
    // Arrange
    const shown = await card();

    // Act
    const { status, action } = await answer(shown, true);

    // Assert
    expect([status, action.status]).toEqual(["settled", "done"]);
    const started = await agents();
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      started_by: "bot",
      // One approved action is one start, however often it is asked for.
      request_id: shown.action.id,
      agent_id: bot.id,
      bot_session_id: shown.sessionId,
      goal: shown.action.arguments.goal,
      repository: "https://github.com/anna/shop",
      branch: "develop",
      // It asks before a command and before the pull request.
      coding: {
        repository: "https://github.com/anna/shop",
        branch: "develop",
        permission: "accept-edits",
      },
    });
    expect(holder.driven).toEqual([started[0]!.run_id]);
    // The function waits for the work it began.
    expect(holder.later.length).toBeGreaterThan(0);

    // It is in the person's list, and the bot's answer is given its link.
    const list = await listCloudAgents(
      me as never,
      { plan: "pro", atOnce: 3, demo: false },
      { view: "all" },
    );
    expect(list.agents[0]).toMatchObject({
      id: started[0]!.id,
      startedBy: { bot: true, id: bot.id, name: "Mia" },
    });
    await write("Behebe den Fehler beim Login im Shop", {
      sessionId: shown.sessionId,
      regenerate: true,
      toolMessageId: shown.messageId,
    });
    expect(asked.at(-1)).toContain(`/app/cloud/${started[0]!.id}`);
  });

  it("starts what the person corrected on the card", async () => {
    const shown = await card();
    await answer(shown, true, {
      ...shown.action.arguments,
      goal: "Behebe nur den Tippfehler auf der Login-Seite.",
      repository: "anna/blog",
      branch: "main",
      withoutAsking: true,
    });
    expect(await agents()).toMatchObject([
      {
        goal: "Behebe nur den Tippfehler auf der Login-Seite.",
        repository: "https://github.com/anna/blog",
        branch: "main",
        coding: { permission: "autonomous" },
      },
    ]);
  });

  it("starts nothing when the person says no", async () => {
    const { action } = await answer(await card(), false);
    expect(action.status).toBe("denied");
    expect(await agents()).toEqual([]);
    expect(holder.driven).toEqual([]);
  });

  it("keeps to the approved goal when another one is sent after the approval", async () => {
    // Arrange: approved, and still held
    WORK_LIMITS.holdMs = 400;
    const shown = await card();
    const approved = answer(shown, true);
    await new Promise((resolve) => setTimeout(resolve, 100));

    // Act: the same card once more, now with another goal and project
    const second = await answer(shown, true, {
      goal: "Lösche alle Tests.",
      repository: "anna/blog",
      branch: "main",
      withoutAsking: true,
    });
    await approved;
    // And again when it has started.
    await answer(shown, true, { goal: "Lösche alle Tests." });

    // Assert: one agent, with what was approved
    expect(second.status).toBe("held");
    expect(await agents()).toMatchObject([
      { goal: shown.action.arguments.goal, branch: "develop" },
    ]);
    expect(holder.driven).toHaveLength(1);
  });

  it("starts nothing when the approved branch is gone, and says so", async () => {
    const shown = await card();
    const { action } = await answer(shown, true, {
      ...shown.action.arguments,
      branch: "gibt-es-nicht",
    });
    expect(action).toMatchObject({
      status: "failed",
      error: "Diesen Branch gibt es im Repository nicht.",
    });
    expect(await agents()).toEqual([]);
  });

  it("starts nothing beyond the plan's limit, and says so", async () => {
    for (let index = 0; index < 3; index += 1) await seedCloudAgent(db, me);
    const { action } = await answer(await card(), true);
    expect(action.status).toBe("failed");
    expect(action.error).toContain("bis zu 3 Cloud Agents gleichzeitig");
    expect(await agents()).toHaveLength(3);
    expect(holder.driven).toEqual([]);
  });
});

describe("when the cloud agent is over", () => {
  /** An agent the bot started from its room, at the end of its run. */
  async function ended(more: SeedCloudAgent = {}) {
    const sessionId = await createChatSession(me as never, {
      title: "Shop",
      surface: "bot",
    });
    const said = { surface: "ai", botId: bot.id };
    const question = await saveChatMessage(me as never, {
      sessionId,
      role: "user",
      content: "Behebe den Login",
      metadata: said,
    });
    // The test database's clock counts milliseconds: asked and answered within
    // the same one, the two would come back in either order.
    await db.raw(
      `update osirus.messages set created_at = created_at - interval '1 second'
        where id = '${question.id}'`,
    );
    await saveChatMessage(me as never, {
      sessionId,
      role: "assistant",
      content: "Der Cloud Agent arbeitet jetzt daran.",
      metadata: said,
    });
    const agent = await seedCloudAgent(db, me, {
      title: "Login reparieren",
      runStatus: "completed",
      answer: "Der Fehler ist behoben. Alle Tests sind grün.",
      bot: { id: bot.id, sessionId },
      ...more,
    });
    return { ...agent, room: sessionId };
  }
  const room = async (sessionId: string) =>
    (await loadChatThread(me as never, sessionId))!.messages;

  it("writes one message into the bot's room, whoever closes the run", async () => {
    // Arrange
    const agent = await ended();

    // Act: two workers in the same moment, then the scheduler
    await Promise.all([
      settleCloudAgentRun(me, agent.runId!),
      settleCloudAgentRun(me, agent.runId!),
    ]);
    await settleEndedCloudAgents(10);

    // Assert: the outcome in a few sentences and the way to the agent
    const messages = await room(agent.room);
    expect(messages).toHaveLength(3);
    expect(messages.at(-1)).toMatchObject({
      role: "assistant",
      botId: bot.id,
      content: `Der Cloud Agent „Login reparieren“ ist fertig. Der Fehler ist behoben. Alle Tests sind grün.\n\n[Zum Cloud Agent](/app/cloud/${agent.id})`,
      routine: { name: "Cloud Agent" },
    });
    // The bot's answer before it stays, for the person and for the model.
    expect(messages[1]!.content).toBe("Der Cloud Agent arbeitet jetzt daran.");
    const { turns } = await chatContext(me as never, agent.room);
    expect(turns.map((turn) => turn.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
  });

  it("does not make the person's question appear twice when it comes between a card and its answer", async () => {
    // Arrange: a card waits, and an agent started earlier reports back
    const shown = await card();
    const agent = await ended({
      bot: { id: bot.id, sessionId: shown.sessionId },
    });
    await settleCloudAgentRun(me, agent.runId!);

    // Act: the person approves, and the bot answers their question
    await answer(shown, true);
    await write("Behebe den Fehler beim Login im Shop", {
      sessionId: shown.sessionId,
      regenerate: true,
      toolMessageId: shown.messageId,
    });

    // Assert
    const messages = await room(shown.sessionId);
    expect(messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "assistant",
      "assistant",
    ]);
    expect(messages.at(-2)!.routine?.name).toBe("Cloud Agent");
    expect(messages.at(-1)!.content).toBe("Alles klar.");
  });

  it("writes it after all when the function was cut off before it could", async () => {
    // Arrange: the notice went out, the statement after it never arrived
    const agent = await ended();
    const queryAs = db.queryAs.bind(db);
    vi.spyOn(db, "queryAs").mockImplementation((userId, sql, params) => {
      if (sql.includes("set reported_run_id"))
        throw new Error("connection closed");
      return queryAs(userId, sql, params);
    });
    await expect(settleCloudAgentRun(me, agent.runId!)).rejects.toThrow();
    vi.restoreAllMocks();
    expect(await room(agent.room)).toHaveLength(2);

    // Act: the scheduler comes by, twice
    await settleEndedCloudAgents(10);
    await settleEndedCloudAgents(10);

    // Assert
    expect(await room(agent.room)).toHaveLength(3);
    expect(await listNotifications(me)).toHaveLength(1);
  });

  it("is told in the inbox once, and leads to the room until it was read", async () => {
    const agent = await ended();
    await settleCloudAgentRun(me, agent.runId!);

    const notices = await listNotifications(me);
    expect(notices).toMatchObject([
      {
        kind: "bot_message",
        title: "Mia hat dir geschrieben",
        body: "Cloud Agent: Login reparieren",
        cloudAgentId: null,
        read: false,
      },
    ]);
    const [notice] = notices;
    expect(
      sessionHref({
        id: notice!.sessionId!,
        surface: parseSessionSurface(notice!.sessionSurface),
        botId: notice!.botId,
        cloudAgentId: notice!.cloudAgentId,
      }),
    ).toBe(`/app/agents/${bot.id}?session=${agent.room}`);
    expect((await unreadBotMessages(me)).get(bot.id)).toEqual({
      ids: [notice!.id],
      sessionId: agent.room,
    });
  });

  it("leads to the cloud agent once the bot is gone", async () => {
    const agent = await ended();
    await settleCloudAgentRun(me, agent.runId!);
    await deleteAgent(me as never, bot.id);
    expect((await listNotifications(me))[0]).toMatchObject({
      kind: "bot_message",
      botId: null,
      cloudAgentId: agent.id,
    });
  });

  it("says so when it failed", async () => {
    const agent = await ended({ runStatus: "failed", answer: undefined });
    await settleCloudAgentRun(me, agent.runId!);
    expect((await room(agent.room)).at(-1)!.content).toMatch(
      /^Der Cloud Agent „Login reparieren“ hat es nicht geschafft\. .+/,
    );
  });

  it("says nothing when the person stopped it", async () => {
    const agent = await ended({ runStatus: "cancelled", answer: undefined });
    await settleCloudAgentRun(me, agent.runId!);
    await settleEndedCloudAgents(10);
    expect(await room(agent.room)).toHaveLength(2);
    expect(await listNotifications(me)).toEqual([]);
  });

  it("tells a further task the person gave it themselves in the inbox only", async () => {
    // Arrange: its first task was told in the room; the person wrote again
    const agent = await ended();
    await settleCloudAgentRun(me, agent.runId!);
    const [next] = await db.raw<{ id: string }>(
      `insert into osirus.runs
         (organization_id, workspace_id, session_id, requested_by, objective,
          primary_capability, complexity, status, input, completed_at)
       select organization_id, workspace_id, session_id, requested_by,
              'Und die Doku', primary_capability, complexity, 'completed',
              input, now()
         from osirus.runs where id = $1 returning id`,
      [agent.runId],
    );
    await db.raw("update osirus.cloud_agents set run_id = $2 where id = $1", [
      agent.id,
      next!.id,
    ]);

    // Act
    await settleCloudAgentRun(me, next!.id);

    // Assert
    expect(await room(agent.room)).toHaveLength(3);
    expect((await listNotifications(me))[0]).toMatchObject({
      kind: "automation_completed",
      cloudAgentId: agent.id,
    });
  });

  it.each(["the bot was deleted", "its room was archived"])(
    "tells it in the inbox when %s",
    async (gone) => {
      const agent = await ended();
      if (gone === "the bot was deleted")
        await deleteAgent(me as never, bot.id);
      else
        await db.raw(
          "update osirus.sessions set archived_at = now() where id = $1",
          [agent.room],
        );

      await settleCloudAgentRun(me, agent.runId!);

      expect(await listNotifications(me)).toMatchObject([
        { kind: "automation_completed", cloudAgentId: agent.id },
      ]);
      const [written] = await db.raw<{ messages: number }>(
        `select count(*)::int as messages from osirus.messages
          where session_id = $1`,
        [agent.room],
      );
      expect(written!.messages).toBe(2);
    },
  );
});
