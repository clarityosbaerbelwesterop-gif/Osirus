import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

// A routine from its planned time to the message in the chat, on a real
// database. Only the outside is replaced: the models, the person's tools and
// the quota.

type Answer = { text: string } | { error: string };
type Plan = Array<{
  toolId: string;
  arguments: Record<string, unknown>;
  reason: string;
}>;

const world = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  tools: [] as unknown[],
  plans: [] as unknown[],
  answer: { text: "Guten Morgen, heute ist ruhig." } as unknown,
  quota: null as unknown,
  asked: [] as string[],
  planned: 0,
}));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    world.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    world.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/gateway/access", () => ({
  modelAccessForUser: async () => ({
    unlimited: false,
    freeOnly: false,
    quota: world.quota,
  }),
}));
vi.mock("../src/lib/gateway/owners", () => ({ isOwnerUser: async () => true }));
vi.mock("../src/lib/gateway/answer", () => ({
  answerModels: async () => ({
    own: [],
    tier: "balanced",
    candidates: [],
    onTier: () => [],
  }),
  botAnswer: async (input: { content: string }) => {
    world.asked.push(input.content);
    return world.answer;
  },
}));
vi.mock("../src/lib/agents/bot-tool-call", () => ({
  planBotWork: async () => {
    world.planned += 1;
    const next = world.plans.shift() ?? [];
    if (next === "nobody") throw new Error("planner_unavailable");
    return next;
  },
}));
vi.mock("../src/lib/agents/bot-tools", async (original) => ({
  ...(await original<typeof import("../src/lib/agents/bot-tools")>()),
  botToolCatalog: async () => world.tools,
}));

const { createRoutine } = await import("../src/lib/agents/routine-store");
const { workRoutine } = await import("../src/lib/agents/routine-run");
const { chatContext, loadChatThread, saveChatMessage } =
  await import("../src/lib/gateway/threads");

let db: TestDatabase;
let me: TestIdentity;
let bot: string;
let sent: unknown[];

/** The person's mail: one tool that reads, one that sends. */
function mailTools() {
  sent = [];
  const tool = (id: string, title: string, reads: boolean) => ({
    id: `mcp:mail/${id}`,
    title,
    summary: title,
    trust: "mcp",
    effect: "external",
    confirmedReadOnly: reads,
    definitionFingerprint: `v1-${id}`,
    inputSchema: z.record(z.string(), z.unknown()),
    run: async (args: unknown) => {
      if (!reads) sent.push(args);
      return { mails: ["Jana fragt nach dem Termin."] };
    },
  });
  return [
    tool("list", "Mail: lesen", true),
    tool("send", "Mail: senden", false),
  ];
}
const read: Plan = [
  { toolId: "mcp:mail/list", arguments: {}, reason: "Liest neue Mails" },
];
const reply: Plan = [
  {
    toolId: "mcp:mail/send",
    arguments: { to: "jana@example.test", text: "Dienstag passt." },
    reason: "Antwort an Jana",
  },
];

beforeAll(async () => {
  db = await createTestDatabase();
  world.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  world.tools = [];
  world.plans = [];
  world.quota = null;
  world.asked = [];
  world.planned = 0;
  world.answer = { text: "Guten Morgen, heute ist ruhig." } satisfies Answer;
  me = await db.seedTenant("routine");
  const [row] = await db.raw<{ id: string }>(
    `insert into osirus.agents
       (organization_id, workspace_id, name, system_prompt, model_id, created_by)
     values ($1, $2, 'Mia', 'Du hilfst.', 'auto', $3) returning id`,
    [me.organizationId, me.workspaceId, me.userId],
  );
  bot = row!.id;
});

async function dueRoutine(
  cadence: "daily" | "hourly" = "daily",
  ago = "1 second",
) {
  const result = await createRoutine(me, bot, {
    name: "Morgen-Briefing",
    objective: "Lies meine Mails.",
    schedule: { cadence, time: "07:30", timeZone: "Europe/Berlin" },
    web: false,
  });
  if ("refused" in result) throw new Error(result.refused);
  await makeDue(result.routine.id, ago);
  return result.routine.id;
}
const makeDue = (id: string, ago = "1 second") =>
  db.raw(
    `update osirus.automations
        set next_run_at = date_trunc('milliseconds', now() - $2::interval)
      where id = $1`,
    [id, ago],
  );
const state = async (id: string) =>
  (
    await db.raw<{
      last_status: string;
      session_id: string | null;
      due: boolean;
    }>(
      `select last_status, session_id, next_run_at <= now() as due
         from osirus.automations where id = $1`,
      [id],
    )
  )[0]!;
const notices = () =>
  db.raw<{ kind: string; title: string }>(
    "select kind, title from osirus.notifications where user_id = $1 order by created_at",
    [me.userId],
  );
const thread = async (id: string) =>
  (await loadChatThread(me, (await state(id)).session_id!))!.messages;

const exhausted = (window: "weekly" | "fiveHour") => ({
  allowed: false,
  windows: [{ window, exhausted: true }],
});

describe("the bot speaks first", () => {
  it("writes its message into its chat and says so once", async () => {
    const id = await dueRoutine();

    await workRoutine(id);
    await workRoutine(id);

    const written = await thread(id);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      role: "assistant",
      content: "Guten Morgen, heute ist ruhig.",
      botId: bot,
      routine: { name: "Morgen-Briefing" },
    });
    expect(await notices()).toEqual([
      { kind: "bot_message", title: "Mia hat dir geschrieben" },
    ]);
  });

  it("keeps every day's message in the thread", async () => {
    const id = await dueRoutine();
    await workRoutine(id);
    await makeDue(id);
    await workRoutine(id);

    expect(await thread(id)).toHaveLength(2);
  });

  it("keeps the answer the person got just before it", async () => {
    const id = await dueRoutine();
    await workRoutine(id);
    const sessionId = (await state(id)).session_id!;
    for (const [role, content] of [
      ["user", "Danke, und morgen?"],
      ["assistant", "Morgen hast du frei."],
    ] as const)
      await saveChatMessage(me, { sessionId, role, content, metadata: {} });
    await makeDue(id);
    await workRoutine(id);

    expect((await thread(id)).map((message) => message.content)).toEqual([
      "Guten Morgen, heute ist ruhig.",
      "Danke, und morgen?",
      "Morgen hast du frei.",
      "Guten Morgen, heute ist ruhig.",
    ]);
  });

  it("reads as question and answer to the bot in the chat", async () => {
    const id = await dueRoutine();
    await workRoutine(id);

    const { turns } = await chatContext(me, (await state(id)).session_id!);

    expect(turns).toEqual([
      {
        role: "user",
        content: "Routine „Morgen-Briefing“: Lies meine Mails.",
      },
      { role: "assistant", content: "Guten Morgen, heute ist ruhig." },
    ]);
  });

  it("gives the bot what it read", async () => {
    world.tools = mailTools();
    world.plans = [read, []];
    const id = await dueRoutine();

    await workRoutine(id);

    expect(world.asked[0]).toContain("Jana fragt nach dem Termin.");
    expect((await thread(id))[0]!.toolSteps).toMatchObject([
      { label: "Mail: lesen", status: "done" },
    ]);
  });

  it("writes with what it remembers about the person", async () => {
    const { keepFacts } = await import("../src/lib/agents/memory-store");
    await keepFacts(me, bot, ["Mag Tabellen lieber als Text."], null);
    const id = await dueRoutine();
    await workRoutine(id);
    expect(world.asked[0]).toContain("- Mag Tabellen lieber als Text.");
  });
});

describe("nothing goes out on its own", () => {
  it("puts a reply on a card and does not send it", async () => {
    world.tools = mailTools();
    world.plans = [read, reply];
    const id = await dueRoutine();

    await workRoutine(id);

    const [message] = await thread(id);
    expect(sent).toEqual([]);
    expect(message!.toolBundle).toMatchObject({
      status: "pending",
      actions: [
        {
          label: "Mail: senden",
          status: "pending",
          arguments: { to: "jana@example.test", text: "Dienstag passt." },
        },
      ],
    });
    expect((await notices())[0]!.title).toBe("Mia wartet auf deine Freigabe");
  });

  it("completes what it puts on a card, and says what it could not prepare", async () => {
    // Arrange: a cloud agent's start, in a repository only one of them has
    const start = (repository: string) => ({
      toolId: "cloud.agent",
      arguments: { goal: "Abhängigkeiten erneuern", repository },
      reason: "Erneuert die Abhängigkeiten",
    });
    world.tools = [
      {
        ...mailTools()[1],
        id: "cloud.agent",
        title: "Cloud Agent starten",
        prepare: async (args: { repository: string }) => {
          if (args.repository !== "shop")
            throw new Error("Dieses Repository gibt es nicht.");
          return { ...args, repository: "anna/shop", branch: "develop" };
        },
      },
    ];
    world.plans = [[start("shop"), start("weg")]];
    const id = await dueRoutine();

    // Act
    await workRoutine(id);

    // Assert
    const [message] = await thread(id);
    expect(
      message!.toolBundle!.actions.map((entry) => entry.arguments),
    ).toEqual([
      {
        goal: "Abhängigkeiten erneuern",
        repository: "anna/shop",
        branch: "develop",
      },
    ]);
    expect(world.asked[0]).toContain("Dieses Repository gibt es nicht.");
    expect(sent).toEqual([]);
  });
});

describe("when the quota is used up", () => {
  it("leaves the time out, asks no model and says so once", async () => {
    world.quota = exhausted("weekly");
    world.tools = mailTools();
    const first = await dueRoutine();
    const second = await dueRoutine();

    const outcomes = [await workRoutine(first), await workRoutine(second)];

    expect(outcomes).toEqual([
      { kind: "done", status: "skipped" },
      { kind: "done", status: "skipped" },
    ]);
    expect([world.planned, world.asked]).toEqual([0, []]);
    expect(await notices()).toEqual([
      { kind: "routine_skipped", title: "Deine Routinen machen Pause" },
    ]);
    expect(await state(first)).toMatchObject({
      last_status: "skipped",
      due: false,
    });
  });

  it("leaves the time out when it runs dry while writing", async () => {
    const id = await dueRoutine();
    world.answer = { error: "quota_exhausted" };

    expect(await workRoutine(id)).toEqual({ kind: "done", status: "skipped" });
  });
});

describe("when it does not work", () => {
  it("tries a second time a little later and then writes one message", async () => {
    const id = await dueRoutine();
    world.answer = { error: "provider_unavailable" };
    const first = await workRoutine(id);
    world.answer = { text: "Jetzt klappt es." };
    const second = await workRoutine(id);

    expect(first).toEqual({ kind: "again", seconds: 180 });
    expect(second).toEqual({ kind: "done", status: "completed" });
    expect(await thread(id)).toHaveLength(1);
  });

  it("stops after the second time and says so once", async () => {
    const id = await dueRoutine();
    world.answer = { error: "provider_unavailable" };

    await workRoutine(id);
    const second = await workRoutine(id);
    const third = await workRoutine(id);

    expect([second, third]).toEqual([
      { kind: "done", status: "failed" },
      { kind: "done", status: "none" },
    ]);
    expect((await notices()).map((notice) => notice.kind)).toEqual([
      "automation_failed",
    ]);
  });

  it("does not make up a briefing when no model could choose the tools", async () => {
    world.tools = mailTools();
    world.plans = ["nobody"];
    const id = await dueRoutine();

    expect((await workRoutine(id)).kind).toBe("again");
    expect(world.asked).toEqual([]);
  });

  it("does not deliver the morning's briefing in the evening", async () => {
    const id = await dueRoutine("daily", "7 hours");

    expect(await workRoutine(id)).toEqual({ kind: "done", status: "missed" });
    expect(await state(id)).toMatchObject({ session_id: null, due: false });
  });
});

describe("a bot at rest", () => {
  it("does not work while it is paused", async () => {
    const id = await dueRoutine();
    await db.raw("update osirus.agents set status = 'paused' where id = $1", [
      bot,
    ]);

    expect(await workRoutine(id)).toEqual({ kind: "done", status: "paused" });
    expect([world.asked, await notices()]).toEqual([[], []]);
  });

  it("stays silent in an hour without anything new", async () => {
    world.answer = { text: "NICHTS_NEUES" };
    const id = await dueRoutine("hourly");

    expect(await workRoutine(id)).toEqual({ kind: "done", status: "quiet" });
    expect((await state(id)).session_id).toBeNull();
    expect(await notices()).toEqual([]);
  });
});
