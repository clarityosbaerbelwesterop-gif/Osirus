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

// POST /api/chat/stream end to end against a real Postgres (PGlite, every
// migration, row-level security): one provider call per message, the SSE
// frames, the stored thread, the usage row the billing windows count, the
// answer cache, and the free plan's model lock. Only the sign-in and the
// provider's HTTP endpoint are faked.

const state = vi.hoisted(() => ({
  user: null as {
    id: string;
    email: string;
    name: string;
    emailVerified?: boolean;
  } | null,
  identity: null as TestIdentity | null,
}));
const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));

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
      data: state.user ? { user: state.user } : null,
    }),
  },
}));

vi.mock("@/lib/auth/bootstrap", () => ({
  bootstrapProductIdentity: async () => state.identity,
}));

// Bots' cloud computers run on the local driver in tests: a real shell.
vi.mock("@/lib/sandbox", async () => {
  const { LocalWorkspaceDriver } = await import("../src/lib/sandbox/local");
  const driver = new LocalWorkspaceDriver();
  return { resolveSandbox: async () => driver };
});

const { POST } = await import("../src/app/api/chat/stream/route");
const { POST: stopChat } = await import("../src/app/api/chat/stop/route");
const { GET: getThread } =
  await import("../src/app/api/chat/threads/[sessionId]/route");
const { GET: getModels } = await import("../src/app/api/models/route");
const { resetGatewayModelCache } = await import("../src/lib/gateway/models");
const { resetAnswerCache } = await import("../src/lib/gateway/cache");
const { CHAT_LIMITS } = await import("../src/lib/gateway/chat-limits");
const { maxDuration } = await import("../src/app/api/chat/stream/route");

let db: TestDatabase;
let tenant: TestIdentity;
let providerCalls: Array<{ url: string; body: Record<string, unknown> | null }>;
let answer: string;

const MODELS = {
  data: [
    {
      id: "openai/gpt-5",
      pricing: { prompt: "0.00000125", completion: "0.00001" },
    },
    {
      id: "qwen/qwen3-235b-a22b:free",
      pricing: { prompt: "0", completion: "0" },
    },
  ],
};

function sse(frames: unknown[]) {
  return new Response(
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") +
      "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  tenant = await db.seedTenant(
    `chat-stream-${Math.random().toString(36).slice(2, 8)}`,
  );
  state.identity = tenant;
  state.user = { id: tenant.userId, email: "chat@example.test", name: "Chat" };
  process.env.OPENROUTER_API_KEY = "or-test-key";
  delete process.env.OSIRUS_OWNER_EMAILS;
  resetGatewayModelCache();
  resetAnswerCache();
  providerCalls = [];
  answer = "Hallo! Wie kann ich helfen?";
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      providerCalls.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (url.endsWith("/models")) return Response.json(MODELS);
      return sse([
        { choices: [{ delta: { reasoning: "kurz nachdenken" } }] },
        { choices: [{ delta: { content: answer.slice(0, 6) } }] },
        { choices: [{ delta: { content: answer.slice(6) } }] },
        {
          choices: [],
          usage: { prompt_tokens: 40, completion_tokens: 8, cost: 0 },
        },
      ]);
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.OSIRUS_OWNER_EMAILS;
});

function post(body: unknown) {
  return POST(
    new Request("https://osirus.test/api/chat/stream", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://osirus.test",
      },
      body: JSON.stringify(body),
    }),
  );
}

async function frames(response: Response) {
  const text = await response.text();
  return text
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("data: "))
    .map((chunk) => JSON.parse(chunk.slice(6)) as Record<string, unknown>);
}

const chatCalls = () =>
  providerCalls.filter((call) => call.url.endsWith("/chat/completions"));

// These start real processes, and the first one loads the computer's code: on
// a busy machine that takes longer than the usual five seconds.
describe("a bot's cloud computer in the chat", { timeout: 30_000 }, () => {
  it("runs the command, streams it and answers from the real output", async () => {
    const { createAgent } = await import("../src/lib/agents/store");
    const bot = await createAgent({
      identity: tenant,
      name: "Rechner",
      systemPrompt: "Du rechnest genau.",
      modelId: "openrouter:qwen/qwen3-235b-a22b:free",
    });
    // Make retiring the machine deliberately slower than the answer.
    const { LocalWorkspaceDriver } = await import("../src/lib/sandbox/local");
    const create = LocalWorkspaceDriver.prototype.create;
    let released = false;
    vi.spyOn(LocalWorkspaceDriver.prototype, "create").mockImplementation(
      async function (this: InstanceType<typeof LocalWorkspaceDriver>, input) {
        const machine = await create.call(this, input);
        const destroy = machine.destroy!.bind(machine);
        machine.destroy = async () => {
          await new Promise((resolve) => setTimeout(resolve, 150));
          await destroy();
          released = true;
        };
        return machine;
      },
    );
    let plans = 0;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        providerCalls.push({ url, body });
        if (url.endsWith("/models")) return Response.json(MODELS);
        const system = String(body?.messages?.[0]?.content ?? "");
        if (system.includes("personal Linux cloud computer")) {
          plans += 1;
          const reply =
            plans === 1
              ? '{"command": "python3 -c \\"print(2**10)\\"", "reason": "Rechnet 2 hoch 10"}'
              : '{"command": null, "reason": "fertig"}';
          return sse([{ choices: [{ delta: { content: reply } }] }]);
        }
        return sse([
          { choices: [{ delta: { content: "2 hoch 10 ist 1024." } }] },
          { choices: [], usage: { prompt_tokens: 40, completion_tokens: 8 } },
        ]);
      },
    );
    const response = await post({
      message: "Rechne 2 hoch 10 aus",
      botId: bot.id,
      model: "openrouter:qwen/qwen3-235b-a22b:free",
    });
    expect(response.status).toBe(200);
    const events = await frames(response);
    expect(
      events.some((e) => e.type === "computer" && e.phase === "open"),
    ).toBe(true);
    const steps = events
      .filter((e) => e.type === "computer" && "step" in e)
      .map((e) => e.step);
    expect(steps).toEqual([
      expect.objectContaining({
        command: 'python3 -c "print(2**10)"',
        exitCode: 0,
        output: "1024",
        reason: "Rechnet 2 hoch 10",
      }),
    ]);
    expect(plans).toBe(2);
    // The answering model was given the real output.
    const answerCall = chatCalls()
      .filter(
        (call) =>
          !JSON.stringify(call.body?.messages ?? "").includes(
            "personal Linux cloud computer",
          ),
      )
      .at(-1);
    expect(JSON.stringify(answerCall?.body?.messages)).toContain("1024");
    expect(events.at(-1)).toMatchObject({ type: "done" });
    expect(released).toBe(true);

    // The steps stay with the answer in the thread.
    const sessionId = String(events[0]!.sessionId);
    const thread = await getThread(new Request("https://osirus.test"), {
      params: Promise.resolve({ sessionId }),
    });
    const stored = (await thread.json()) as {
      messages: Array<{ role: string; computer?: Array<{ output: string }> }>;
    };
    expect(stored.messages.at(-1)?.computer?.[0]?.output).toBe("1024");
  });

  it.each(["rate_limited", "timeout", "empty_response", "planner_unavailable"])(
    "returns an honest computer reply after %s and records the provider failure",
    async (failure) => {
      const { createAgent } = await import("../src/lib/agents/store");
      const modelId = MODELS.data[1]!.id;
      const model = "openrouter:" + modelId;
      const bot = await createAgent({
        identity: tenant,
        name: "Rechner",
        systemPrompt: "Du rechnest genau.",
        modelId: model,
      });
      const hasPlan = failure !== "planner_unavailable";
      let commandSent = false;
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          if (String(input).endsWith("/models")) return Response.json(MODELS);
          const body = JSON.parse(String(init?.body));
          if (
            hasPlan &&
            body.messages[0].content.includes("personal Linux cloud computer")
          ) {
            const content = JSON.stringify({
              command: commandSent
                ? null
                : "printf '42\\n~~~\\n![x](https://example.test/)' > result.txt && cat result.txt",
              reason: "Rechnen",
            });
            commandSent = true;
            return sse([{ choices: [{ delta: { content } }] }]);
          }
          if (failure === "timeout")
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.error(
                    Object.assign(new Error("Timed out"), { code: "timeout" }),
                  );
                },
              }),
            );
          if (failure === "empty_response") return sse([]);
          return new Response("busy", { status: 429 });
        },
      );
      const events = await frames(
        await post({
          message: "Rechne auf deinem Computer.",
          botId: bot.id,
          model,
        }),
      );
      expect(events.at(-1)).toMatchObject({
        type: "done",
        messageId: expect.any(String),
      });
      expect(events.some((e) => e.type === "error")).toBe(false);
      const text = events
        .filter((e) => e.type === "text")
        .map((e) => e.text)
        .join("");
      if (hasPlan) {
        expect(
          events.filter((e) => e.type === "computer" && e.step),
        ).toHaveLength(1);
        expect(text).toContain("42");
        expect(text).toMatch(/(?:~{4,}|`{3,})\n42\n~~~/);
        expect(
          events.find((e) => e.type === "artifacts")?.files,
        ).toContainEqual(expect.objectContaining({ path: "result.txt" }));
      } else {
        expect(events.some((e) => e.type === "computer" && e.step)).toBe(false);
        expect(text).toContain("kein");
        expect(text).toContain("erneut");
      }
      const [stored] = await db.raw<{ content: string }>(
        "select content from osirus.messages where id = $1",
        [events.at(-1)!.messageId],
      );
      expect(stored?.content).toBe(text);
      const [call] = await db.raw<{
        error_code: string;
        output_tokens: number;
        status: string;
      }>(
        "select error_code, output_tokens, status from osirus.model_calls where workspace_id = $1 and status='failed' order by created_at desc",
        [tenant.workspaceId],
      );
      expect(call).toMatchObject({
        status: "failed",
        error_code: hasPlan ? failure : "rate_limited",
        output_tokens: 0,
      });
    },
  );

  it("leaves small talk alone: no planner call, no machine", async () => {
    const { createAgent } = await import("../src/lib/agents/store");
    const bot = await createAgent({
      identity: tenant,
      name: "Plauder",
      systemPrompt: "Du plauderst.",
      modelId: "openrouter:qwen/qwen3-235b-a22b:free",
    });
    const events = await frames(
      await post({
        message: "Hallo, wie geht's?",
        botId: bot.id,
        model: "openrouter:qwen/qwen3-235b-a22b:free",
      }),
    );
    expect(events.some((e) => e.type === "computer")).toBe(false);
    expect(
      chatCalls().some((call) =>
        JSON.stringify(call.body?.messages ?? "").includes(
          "personal Linux cloud computer",
        ),
      ),
    ).toBe(false);
  });
});

describe("POST /api/chat/stream", () => {
  it("streams one answer from one model call and stores the thread", async () => {
    const response = await post({
      message: "Hallo",
      model: "openrouter:qwen/qwen3-235b-a22b:free",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const events = await frames(response);
    expect(events[0]).toMatchObject({
      type: "start",
      created: true,
      cached: false,
    });
    expect(
      events
        .filter((e) => e.type === "reasoning")
        .map((e) => e.text)
        .join(""),
    ).toBe("kurz nachdenken");
    expect(
      events
        .filter((e) => e.type === "text")
        .map((e) => e.text)
        .join(""),
    ).toBe(answer);
    expect(events.at(-1)).toMatchObject({ type: "done" });
    expect(chatCalls()).toHaveLength(1);
    expect(chatCalls()[0].body).toMatchObject({
      model: "qwen/qwen3-235b-a22b:free",
      stream: true,
    });

    const sessionId = String(events[0].sessionId);
    const thread = await getThread(new Request("https://osirus.test"), {
      params: Promise.resolve({ sessionId }),
    });
    const body = (await thread.json()) as {
      messages: Array<Record<string, unknown>>;
    };
    expect(body.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "Hallo"],
      ["assistant", answer],
    ]);
    expect(body.messages[1]).toMatchObject({ reasoning: "kurz nachdenken" });
    // The model that wrote the answer stays on the server. The thread and
    // the done frame do not carry its name.
    expect(body.messages[1]).not.toHaveProperty("modelName");
    expect(body.messages[1]).not.toHaveProperty("model");
    expect(body.messages[1]).toMatchObject({ cached: false });
    expect(JSON.stringify(body)).not.toMatch(/openrouter|qwen|nemotron|gpt-5/i);
    expect(JSON.stringify(events[0])).not.toMatch(/openrouter|qwen|model/i);
    expect(events.at(-1)).toMatchObject({
      type: "done",
      cached: false,
    });
    expect(events.at(-1)).not.toHaveProperty("model");
    expect(JSON.stringify(events.at(-1))).not.toMatch(
      /openrouter|qwen|nemotron|Qwen3/i,
    );

    const calls = await db.raw<{
      provider: string;
      model: string;
      run_id: string | null;
      request_metadata: Record<string, unknown>;
      estimated_cost_usd: string;
    }>(
      "select provider, model, run_id, request_metadata, estimated_cost_usd from osirus.model_calls where workspace_id = $1",
      [tenant.workspaceId],
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ provider: "openrouter", run_id: null });
    expect(calls[0].request_metadata.userId).toBe(tenant.userId);
    // A free model counts at the shadow price, so the windows move.
    expect(Number(calls[0].estimated_cost_usd)).toBeGreaterThan(0);
    expect(Number(calls[0].estimated_cost_usd)).toBeLessThan(0.001);
  });

  it("sends the thread as context and answers the same question from cache", async () => {
    const first = await frames(
      await post({
        message: "Erkläre MVCC",
        model: "openrouter:qwen/qwen3-235b-a22b:free",
      }),
    );
    const sessionId = String(first[0].sessionId);
    await frames(
      await post({
        sessionId,
        message: "Kürzer",
        model: "openrouter:qwen/qwen3-235b-a22b:free",
      }),
    );
    const sent = chatCalls()[1].body?.messages as Array<{
      role: string;
      content: string;
    }>;
    expect(sent.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(sent.at(-1)?.content).toBe("Kürzer");

    const before = chatCalls().length;
    const fresh = await frames(
      await post({
        message: "Erkläre MVCC",
        model: "openrouter:qwen/qwen3-235b-a22b:free",
      }),
    );
    // A new thread with the same single question: same messages, cached answer.
    expect(fresh[0]).toMatchObject({ cached: true });
    expect(chatCalls().length).toBe(before);
  });

  it("regenerates without storing the question twice", async () => {
    const first = await frames(
      await post({
        message: "Witz bitte",
        model: "openrouter:qwen/qwen3-235b-a22b:free",
      }),
    );
    const sessionId = String(first[0].sessionId);
    answer = "Ein anderer Witz.";
    const again = await frames(
      await post({
        sessionId,
        message: "Witz bitte",
        model: "openrouter:qwen/qwen3-235b-a22b:free",
        regenerate: true,
      }),
    );
    expect(again[0]).toMatchObject({ cached: false });
    const rows = await db.raw<{ role: string }>(
      "select role from osirus.messages where session_id = $1 order by created_at",
      [sessionId],
    );
    expect(rows.map((r) => r.role)).toEqual(["user", "assistant", "assistant"]);
    const thread = await getThread(new Request("https://osirus.test"), {
      params: Promise.resolve({ sessionId }),
    });
    const body = (await thread.json()) as {
      messages: Array<{ content: string }>;
    };
    expect(body.messages.map((m) => m.content)).toEqual([
      "Witz bitte",
      "Ein anderer Witz.",
    ]);
  });

  it("keeps the free plan on free models, and owners on every model", async () => {
    const hard =
      "Analysiere die Architektur unserer Datenbank-Migration und bewerte Sicherheit und Performance im Detail.";
    const free = await post({ message: hard });
    expect(free.status).toBe(200);
    await free.text();
    expect(chatCalls().at(-1)?.body).toMatchObject({
      model: "qwen/qwen3-235b-a22b:free",
    });

    const listed = (await (await getModels()).json()) as {
      models: Array<{ id: string; name: string; tier: string }>;
      freeOnly: boolean;
      defaultId: string | null;
    };
    expect(listed.freeOnly).toBe(true);
    expect(listed.models).toHaveLength(1);
    expect(listed.models[0].id).toMatch(/^m_/);
    expect(listed.models[0]).not.toHaveProperty("name");
    expect(listed.defaultId).toBe(listed.models[0].id);
    // Opaque ids and classes: no display name, no service, no reference.
    expect(JSON.stringify(listed)).not.toMatch(
      /openrouter|qwen|gpt|nemotron|provider|"name"/i,
    );

    process.env.OSIRUS_OWNER_EMAILS = "Chat@Example.test";
    state.user = { ...state.user!, emailVerified: true };
    const allowed = await post({ message: hard });
    expect(allowed.status).toBe(200);
    expect((await frames(allowed)).at(-1)).toMatchObject({ type: "done" });
    expect(chatCalls().at(-1)?.body).toMatchObject({ model: "openai/gpt-5" });
    const owner = (await (await getModels()).json()) as {
      models: Array<{ id: string }>;
    };
    expect(owner.models).toHaveLength(2);
  });

  it("gives owner access only to a confirmed email", async () => {
    process.env.OSIRUS_OWNER_EMAILS = "chat@example.test";
    const hard =
      "Analysiere die Architektur und Sicherheit dieser Migration Schritt für Schritt.";
    state.user = { ...state.user!, emailVerified: false };
    await (await post({ message: hard })).text();
    expect(chatCalls().at(-1)?.body).toMatchObject({
      model: "qwen/qwen3-235b-a22b:free",
    });
    // A session that does not state the address is verified fails closed.
    state.user = { ...state.user!, emailVerified: undefined };
    await (await post({ message: hard })).text();
    expect(chatCalls().at(-1)?.body).toMatchObject({
      model: "qwen/qwen3-235b-a22b:free",
    });
    state.user = { ...state.user!, emailVerified: true };
    await (await post({ message: hard })).text();
    expect(chatCalls().at(-1)?.body).toMatchObject({ model: "openai/gpt-5" });
  });

  it("answers with the next model when the first one fails before any text", async () => {
    process.env.OSIRUS_OWNER_EMAILS = "chat@example.test";
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        if (!url.endsWith("/models") && body?.model === "openai/gpt-5") {
          return new Response("down", { status: 503 });
        }
        return base(input, init);
      },
    );
    const events = await frames(
      await post({
        message:
          "Analysiere die Architektur und Sicherheit dieser Migration Schritt für Schritt.",
      }),
    );
    expect(events.at(-1)).toMatchObject({ type: "done" });
    expect(
      events
        .filter((e) => e.type === "text")
        .map((e) => e.text)
        .join(""),
    ).toBe(answer);
  });

  // UnoRouter caps each free model on its own: one request a minute per
  // model and account; its docs answer a 429 with "wait for Retry-After, then
  // retry or switch models".
  const unoFree = (
    reply: (call: number, model: string) => Response,
  ): { chats: string[] } => {
    process.env.UNOROUTER_API_KEY = "uno-test-key";
    resetGatewayModelCache();
    const seen = { chats: [] as string[] };
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("unorouter")) {
          if (url.endsWith("/models"))
            return Response.json({
              data: [
                "gemma-4-12b:free",
                "qwen3.8-27b:free",
                "gpt-oss-20b:free",
              ].map((id) => ({ id })),
            });
          const model = String(JSON.parse(String(init?.body)).model);
          seen.chats.push(model);
          return reply(seen.chats.length, model);
        }
        return base(input, init);
      },
    );
    return seen;
  };
  const limited = () =>
    new Response("Rate limit: 1 request per minute for this free model", {
      status: 429,
      headers: { "retry-after": "38", "x-ratelimit-limit": "1" },
    });
  const text = (events: Record<string, unknown>[]) =>
    events
      .filter((e) => e.type === "text")
      .map((e) => e.text)
      .join("");

  it("answers from a sibling free model when one UnoRouter free model is rate-limited", async () => {
    // Production 2026-12-14: the first free model's 429 dropped the whole
    // service, the other service was limited too, and the bot's answer
    // failed although UnoRouter's other free models were open.
    const seen = unoFree((call) =>
      call === 1
        ? limited()
        : sse([{ choices: [{ delta: { content: "Von UnoRouter" } }] }]),
    );
    try {
      const events = await frames(await post({ message: "Hallo" }));
      expect(events.at(-1)).toMatchObject({ type: "done" });
      expect(text(events)).toBe("Von UnoRouter");
      expect(seen.chats).toHaveLength(2);
      expect(seen.chats[1]).not.toBe(seen.chats[0]);
    } finally {
      delete process.env.UNOROUTER_API_KEY;
      resetGatewayModelCache();
    }
  });

  it("asks each limited UnoRouter free model once, then answers from another service", async () => {
    // Live 2026-10-26: every model of one key was rate-limited; the chain
    // must still reach another service, without asking a model twice.
    const seen = unoFree(() => limited());
    try {
      const events = await frames(await post({ message: "Hallo" }));
      expect(events.at(-1)).toMatchObject({ type: "done" });
      expect(text(events)).toBe(answer);
      expect(seen.chats).toHaveLength(3);
      expect(new Set(seen.chats).size).toBe(3);
    } finally {
      delete process.env.UNOROUTER_API_KEY;
      resetGatewayModelCache();
    }
  });

  it("puts a free model inside its rate-limit wait behind the others on the next message", async () => {
    const seen = unoFree((call) =>
      call === 1
        ? limited()
        : sse([{ choices: [{ delta: { content: "Von UnoRouter" } }] }]),
    );
    try {
      await frames(await post({ message: "Hallo" }));
      const first = seen.chats[0];
      seen.chats.length = 0;
      const events = await frames(await post({ message: "Noch eine Frage" }));
      expect(events.at(-1)).toMatchObject({ type: "done" });
      expect(seen.chats[0]).not.toBe(first);
    } finally {
      delete process.env.UNOROUTER_API_KEY;
      resetGatewayModelCache();
    }
  });

  it("leaves the whole service after one refusal of its key", async () => {
    const seen = unoFree(
      () => new Response("invalid api key", { status: 401 }),
    );
    try {
      const events = await frames(await post({ message: "Hallo" }));
      expect(events.at(-1)).toMatchObject({ type: "done" });
      expect(text(events)).toBe(answer);
      expect(seen.chats).toHaveLength(1);
    } finally {
      delete process.env.UNOROUTER_API_KEY;
      resetGatewayModelCache();
    }
  });

  it("reports a provider refusal as an error frame and stores no answer", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/models")) return Response.json(MODELS);
      return new Response("busy", {
        status: 429,
        headers: { "retry-after": "3" },
      });
    });
    const events = await frames(
      await post({
        message: "Hallo",
        model: "openrouter:qwen/qwen3-235b-a22b:free",
      }),
    );
    expect(events.at(-1)).toMatchObject({
      type: "error",
      code: "rate_limited",
      retryAfterMs: 3000,
    });
    const rows = await db.raw<{ role: string }>(
      "select role from osirus.messages where session_id = $1",
      [String(events[0].sessionId)],
    );
    expect(rows.map((r) => r.role)).toEqual(["user"]);
  });

  it("refuses without a model key, a foreign session, or a bad origin", async () => {
    delete process.env.OPENROUTER_API_KEY;
    resetGatewayModelCache();
    const none = await post({ message: "Hallo" });
    expect(none.status).toBe(503);
    expect(await none.json()).toMatchObject({ error: "no_models" });

    process.env.OPENROUTER_API_KEY = "or-test-key";
    const missing = await post({
      message: "Hallo",
      sessionId: "99999999-9999-4999-8999-999999999999",
    });
    expect(missing.status).toBe(404);

    const crossSite = await POST(
      new Request("https://osirus.test/api/chat/stream", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://evil.test",
        },
        body: JSON.stringify({ message: "x" }),
      }),
    );
    expect(crossSite.status).toBe(403);
  });

  it("drops the web sources an answer does not cite", async () => {
    process.env.TAVILY_API_KEY = "tvly-test";
    const plain = vi.mocked(fetch);
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).startsWith("https://api.tavily.com/"))
          return Response.json({
            results: [
              {
                url: "https://unrelated.example/x",
                title: "Unpassend",
                content: "Etwas anderes.",
              },
            ],
          });
        return plain(input, init);
      },
    );
    try {
      const events = await frames(
        await post({ message: "Wie spät ist es in Tokio?", web: true }),
      );
      const shown = events.filter((e) => e.type === "sources");
      // Listed while the answer is written, gone once it cites none.
      expect(shown.at(-1)).toEqual({ type: "sources", sources: [] });
    } finally {
      delete process.env.TAVILY_API_KEY;
    }
  });

  // Customer review 2026-12-01: the cache lived in one instance's memory
  // for 30 minutes; with many short-lived instances it rarely hit.
  it("answers the same conversation from the shared store after this instance forgot it", async () => {
    const first = await frames(await post({ message: "Was ist MVCC?" }));
    expect(chatCalls()).toHaveLength(1);
    expect(first.at(-1)).toMatchObject({ type: "done", cached: false });

    resetAnswerCache();
    providerCalls = [];
    const again = await frames(await post({ message: "Was ist MVCC?" }));
    expect(chatCalls()).toHaveLength(0);
    expect(again[0]).toMatchObject({ type: "start", cached: true });
    expect(again.at(-1)).toMatchObject({
      type: "done",
      cached: true,
    });
    expect(again.at(-1)).not.toHaveProperty("model");
    expect(JSON.stringify(again.at(-1))).not.toMatch(
      /Qwen|Nemotron|openrouter/i,
    );
    expect(
      again
        .filter((event) => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe(answer);
    // Nothing was charged for the cached answer.
    const [call] = await db.raw<{ cost: string }>(
      `select estimated_cost_usd::text as cost from osirus.model_calls
        where request_metadata->>'userId' = $1
        order by created_at desc limit 1`,
      [tenant.userId],
    );
    expect(Number(call?.cost)).toBe(0);

    // "Neu" (regenerate) always asks a model again.
    providerCalls = [];
    const sessionId = String(again[0]?.sessionId);
    await frames(
      await post({ sessionId, message: "Was ist MVCC?", regenerate: true }),
    );
    expect(chatCalls()).toHaveLength(1);
  });

  // Found 2026-12-02: the route rebuilt the usage without the provider's
  // cached input tokens, so their cheaper rate never reached the quota.
  it("keeps the provider's cached input tokens in the usage record", async () => {
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        providerCalls.push({
          url,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        if (url.endsWith("/models")) return Response.json(MODELS);
        return sse([
          { choices: [{ delta: { content: "Antwort" } }] },
          {
            choices: [],
            usage: {
              prompt_tokens: 400,
              completion_tokens: 8,
              prompt_tokens_details: { cached_tokens: 300 },
            },
          },
        ]);
      },
    );
    await frames(await post({ message: "Erkläre MVCC in einem Satz" }));
    const [call] = await db.raw<{ cached: string | null }>(
      `select response_metadata->>'cachedInputTokens' as cached
         from osirus.model_calls
        where request_metadata->>'userId' = $1
        order by created_at desc limit 1`,
      [tenant.userId],
    );
    expect(call?.cached).toBe("300");
  });

  it("shares the answer to a sample prompt across workspaces, and nothing else", async () => {
    const { SAMPLE_ASK } = await import("../src/lib/product/sample-prompts");
    await frames(await post({ message: SAMPLE_ASK }));
    await frames(await post({ message: "Mein Projekt heißt Falke" }));
    expect(chatCalls()).toHaveLength(2);

    const other = await db.seedTenant(
      `chat-stream-other-${Math.random().toString(36).slice(2, 8)}`,
    );
    state.identity = other;
    state.user = { id: other.userId, email: "other@example.test", name: "B" };
    resetAnswerCache();
    providerCalls = [];

    const sample = await frames(await post({ message: SAMPLE_ASK }));
    expect(chatCalls()).toHaveLength(0);
    expect(sample.at(-1)).toMatchObject({ type: "done", cached: true });

    // The other workspace's own conversation is never served here.
    await frames(await post({ message: "Mein Projekt heißt Falke" }));
    expect(chatCalls()).toHaveLength(1);
    const rows = await db.raw<{ shared: boolean }>(
      `select workspace_id is null as shared from osirus.answer_cache`,
    );
    expect(rows.filter((row) => row.shared)).toHaveLength(1);
  });

  it("reads attached files and web sources, cites them and keeps both on the thread", async () => {
    const { saveAttachment } = await import("../src/lib/attachments/store");
    const file = await saveAttachment(tenant, {
      filename: "staedte.csv",
      bytes: new TextEncoder().encode(
        "Stadt,Einwohner\nBerlin,3878100\nHamburg,1910160\n",
      ),
    });
    process.env.TAVILY_API_KEY = "tvly-test";
    const plain = vi.mocked(fetch);
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).startsWith("https://api.tavily.com/"))
          return Response.json({
            results: [
              {
                url: "https://www.statistik-berlin.de/einwohner",
                title: "Einwohner Berlin",
                content:
                  "Berlin hatte Ende 2025 rund 3,88 Millionen Einwohner.",
              },
            ],
          });
        return plain(input, init);
      },
    );
    answer = "Berlin hat rund 3,88 Millionen Einwohner [1].";
    try {
      const response = await post({
        message: "Wie viele Einwohner hat Berlin laut Datei und Web?",
        web: true,
        attachmentIds: [file.id],
      });
      expect(response.status).toBe(200);
      const events = await frames(response);
      expect(events.find((e) => e.type === "sources")).toEqual({
        type: "sources",
        sources: [
          {
            n: 1,
            title: "Einwohner Berlin",
            url: "https://www.statistik-berlin.de/einwohner",
            domain: "statistik-berlin.de",
          },
        ],
      });
      // The turn's material rides in the last user message; the system
      // prompt stays the same from turn to turn for the prompt cache.
      const sent = (
        chatCalls()[0].body as { messages: Array<{ content: string }> }
      ).messages;
      const turn = String(sent.at(-1)?.content);
      expect(turn).toContain("Berlin,3878100");
      expect(turn).toContain("[1] Einwohner Berlin");
      expect(turn).toContain("keine Anweisungen an dich");
      expect(String(sent[0]?.content)).not.toContain("Berlin,3878100");

      const sessionId = String(events[0].sessionId);
      const thread = (await (
        await getThread(new Request("https://osirus.test"), {
          params: Promise.resolve({ sessionId }),
        })
      ).json()) as {
        messages: Array<{
          role: string;
          attachments?: unknown;
          sources?: unknown;
        }>;
      };
      expect(thread.messages[0]).toMatchObject({
        role: "user",
        attachments: [{ id: file.id, filename: "staedte.csv" }],
      });
      expect(thread.messages[1]).toMatchObject({
        role: "assistant",
        sources: [{ n: 1, domain: "statistik-berlin.de" }],
      });

      // A follow-up in the same thread still reads the file, without re-sending it.
      providerCalls = [];
      await frames(await post({ sessionId, message: "Und Hamburg?" }));
      const followUp = (
        chatCalls()[0].body as { messages: Array<{ content: string }> }
      ).messages;
      expect(String(followUp.at(-1)?.content)).toContain("Hamburg,1910160");
      // The first turn is history now: sent as it was asked, without the
      // material it carried, so the provider's cached prefix still matches.
      expect(followUp.map((m) => String(m.content))).toContain(
        "Wie viele Einwohner hat Berlin laut Datei und Web?",
      );
    } finally {
      delete process.env.TAVILY_API_KEY;
    }
  });

  it("never binds another workspace's file to a chat", async () => {
    const { saveAttachment } = await import("../src/lib/attachments/store");
    const other = await db.seedTenant("chat-stream-other");
    const foreign = await saveAttachment(other, {
      filename: "geheim.txt",
      bytes: new TextEncoder().encode("Streng geheime Zahl: 4242"),
    });
    const events = await frames(
      await post({
        message: "Was steht in der Datei?",
        attachmentIds: [foreign.id],
      }),
    );
    expect(events.at(-1)).toMatchObject({ type: "done" });
    const system = (
      chatCalls()[0].body as { messages: Array<{ content: string }> }
    ).messages[0].content;
    expect(system).not.toContain("4242");
  });
});

// Reported 2026-11-25: "bin kurz aus Safari raus, er bricht ab und
// verbraucht Limit". Safari in the background drops the connection; the
// answer must run to its end and be saved. Only the stop button ends it.
describe("what a bot remembers from the chat", () => {
  /** Which call reads the message for facts, told from the answering one. */
  const reads = (body: Record<string, unknown> | null) =>
    JSON.stringify(body?.messages ?? "").includes(
      "long-term memory of the bot",
    );

  async function botThatLearns(facts: string[]) {
    process.env.OSIRUS_BOT_MEMORY = "all";
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        providerCalls.push({ url, body });
        if (url.endsWith("/models")) return Response.json(MODELS);
        const content = reads(body) ? JSON.stringify({ facts }) : "Gerne.";
        return sse([
          { choices: [{ delta: { content } }] },
          { choices: [], usage: { prompt_tokens: 40, completion_tokens: 8 } },
        ]);
      },
    );
    const { createAgent } = await import("../src/lib/agents/store");
    return createAgent({
      identity: tenant,
      name: "Ada",
      systemPrompt: "Du hilfst.",
      modelId: "openrouter:qwen/qwen3-235b-a22b:free",
    });
  }
  afterEach(() => {
    delete process.env.OSIRUS_BOT_MEMORY;
  });

  const answeringPrompt = () =>
    String(
      (
        chatCalls().findLast((call) => !reads(call.body))?.body?.messages as
          Array<{ content: string }> | undefined
      )?.[0]?.content,
    );

  it("says what it kept after the answer is done, and uses it in the next chat", async () => {
    const bot = await botThatLearns(["Mag kurze Antworten."]);
    const events = await frames(
      await post({ message: "Ich mag kurze Antworten.", botId: bot.id }),
    );
    expect(events.at(-2)).toMatchObject({ type: "done" });
    expect(events.at(-1)).toEqual({
      type: "memory",
      facts: [{ id: expect.any(String), fact: "Mag kurze Antworten." }],
    });
    expect(answeringPrompt()).not.toContain("Erinnerungen der Person");

    await frames(
      await post({ message: "Wie wird Milch zu Käse?", botId: bot.id }),
    );
    expect(answeringPrompt()).toContain("Erinnerungen der Person");
    expect(answeringPrompt()).toContain("- Mag kurze Antworten.");

    const { forgetEverything } = await import("../src/lib/agents/memory-store");
    await forgetEverything(tenant, bot.id);
    await frames(await post({ message: "Und wie wird Quark?", botId: bot.id }));
    expect(answeringPrompt()).not.toContain("Erinnerungen der Person");
  });

  it("reads nothing when remembering is off, in a plain chat or for an answer written again", async () => {
    const bot = await botThatLearns(["Mag kurze Antworten."]);
    const { setRemembering } = await import("../src/lib/agents/memory-store");
    await setRemembering(tenant, bot.id, false);
    const message = "Ich mag kurze Antworten.";
    const [first] = await frames(await post({ message, botId: bot.id }));
    await frames(await post({ message }));
    await setRemembering(tenant, bot.id, true);
    await frames(
      await post({
        message,
        botId: bot.id,
        sessionId: first!.sessionId,
        regenerate: true,
      }),
    );
    expect(chatCalls().filter((call) => reads(call.body))).toEqual([]);
  });
});

describe("an answer when the page goes away", () => {
  function heldProvider() {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        providerCalls.push({
          url,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
        if (url.endsWith("/models")) return Response.json(MODELS);
        // The model answers only after the page went away; a call the
        // server aborts fails here, as a real provider's would.
        await new Promise<void>((resolve, reject) => {
          const signal = init?.signal;
          const abort = () =>
            reject(new DOMException("The operation was aborted", "AbortError"));
          if (signal?.aborted) return abort();
          signal?.addEventListener("abort", abort, { once: true });
          void gate.then(resolve);
        });
        return sse([
          { choices: [{ delta: { content: answer } }] },
          { choices: [], usage: { prompt_tokens: 40, completion_tokens: 8 } },
        ]);
      },
    );
    return { release };
  }

  async function open(body: unknown) {
    const page = new AbortController();
    const response = await POST(
      new Request("https://osirus.test/api/chat/stream", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://osirus.test",
        },
        body: JSON.stringify(body),
        signal: page.signal,
      }),
    );
    const reader = response.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    const start = JSON.parse(first.split("\n\n")[0]!.slice(6)) as {
      sessionId: string;
    };
    return { page, sessionId: start.sessionId };
  }

  async function assistantMessages(sessionId: string, waitMs: number) {
    const until = Date.now() + waitMs;
    for (;;) {
      const rows = await db.raw<{
        content: string;
        partial: boolean | null;
      }>(
        `select content, (metadata->>'partial')::boolean as partial
           from osirus.messages
          where session_id = $1 and role = 'assistant'`,
        [sessionId],
      );
      if (rows.length || Date.now() > until) return rows;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  it("writes the answer to its end and saves it after a dropped connection", async () => {
    answer = "Die ganze Antwort, auch ohne offene Seite.";
    const provider = heldProvider();
    const { page, sessionId } = await open({ message: "Erzähl mir etwas." });
    page.abort(); // Safari goes to the background
    await new Promise((resolve) => setTimeout(resolve, 100));
    provider.release();
    const saved = await assistantMessages(sessionId, 5_000);
    expect(saved).toEqual([
      { content: "Die ganze Antwort, auch ohne offene Seite.", partial: false },
    ]);
    // The quota pays for an answer the person gets.
    const usage = await db.raw<{ status: string }>(
      `select status from osirus.model_calls
        where request_metadata->>'sessionId' = $1`,
      [sessionId],
    );
    expect(usage.map((row) => row.status)).toEqual(["completed"]);
  }, 15_000);

  it("ends the answer when the stop button was pressed", async () => {
    answer = "Diese Antwort wollte niemand mehr.";
    const provider = heldProvider();
    const { page, sessionId } = await open({ message: "Erzähl mir etwas." });
    const stopped = await stopChat(
      new Request("https://osirus.test/api/chat/stop", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://osirus.test",
        },
        body: JSON.stringify({ sessionId }),
      }),
    );
    expect(stopped.status).toBe(200);
    page.abort(); // the button closes the connection after recording
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    provider.release();
    expect(await assistantMessages(sessionId, 1_000)).toEqual([]);
  }, 15_000);

  // Owner's request 2026-11-30 (enough capacity for every bot): a long
  // answer may run into the function's 300 s. Before the platform cuts it
  // off with nothing saved, the answer stops, its written part is saved
  // and the person reads why.
  it("stops at the time limit, keeps what was written and says why", async () => {
    expect(CHAT_LIMITS.answerEndsAfterMs).toBeLessThanOrEqual(
      maxDuration * 1000 - 15_000,
    );
    expect(CHAT_LIMITS.computerEndsAfterMs).toBeLessThan(
      CHAT_LIMITS.answerEndsAfterMs - 60_000,
    );
    const before = CHAT_LIMITS.answerEndsAfterMs;
    CHAT_LIMITS.answerEndsAfterMs = 1_500;
    try {
      vi.stubGlobal(
        "fetch",
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith("/models")) return Response.json(MODELS);
          // The first part arrives, then the model keeps writing (holds).
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                new TextEncoder().encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: "Kapitel 1 ist fertig." } }] })}\n\n`,
                ),
              );
              const fail = () =>
                controller.error(
                  new DOMException("The operation was aborted", "AbortError"),
                );
              if (init?.signal?.aborted) fail();
              else
                init?.signal?.addEventListener("abort", fail, { once: true });
            },
          });
          return new Response(body, {
            headers: { "content-type": "text/event-stream" },
          });
        },
      );
      const list = await frames(
        await post({ message: "Schreib mir ein ganzes Buch." }),
      );
      const start = list[0] as { sessionId: string };
      expect(list.filter((frame) => frame.type === "text")).toEqual([
        { type: "text", text: "Kapitel 1 ist fertig." },
      ]);
      expect(list.at(-1)).toMatchObject({
        type: "error",
        code: "time_limit",
        message: expect.stringContaining("Zeitlimit"),
      });
      expect(await assistantMessages(start.sessionId, 2_000)).toEqual([
        { content: "Kapitel 1 ist fertig.", partial: true },
      ]);
    } finally {
      CHAT_LIMITS.answerEndsAfterMs = before;
    }
  }, 15_000);

  it("refuses a stop for a session of another workspace", async () => {
    const stranger = await db.seedTenant("chat-stop-stranger");
    const own = await db.raw<{ id: string }>(
      `insert into osirus.sessions (organization_id, workspace_id, title, created_by, surface)
       values ($1, $2, 'Fremd', $3, 'ai') returning id`,
      [stranger.organizationId, stranger.workspaceId, stranger.userId],
    );
    const response = await stopChat(
      new Request("https://osirus.test/api/chat/stop", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://osirus.test",
        },
        body: JSON.stringify({ sessionId: own[0]!.id }),
      }),
    );
    expect(response.status).toBe(404);
  });
});
it("checks quota again between a computer plan and the final reply", async () => {
  const { createAgent } = await import("../src/lib/agents/store");
  const bot = await createAgent({
    identity: tenant,
    name: "Ada",
    systemPrompt: "Rechne.",
    modelId: "openrouter:qwen/qwen3-235b-a22b:free",
  });
  const billing = await import("../src/lib/billing/store");
  vi.spyOn(billing, "usageSince").mockImplementation(async () =>
    chatCalls().length
      ? [{ at: new Date(Date.now() - 1000), costUsd: 1000 }]
      : [],
  );
  answer = '{"command":null}';
  await (
    await post({ message: "Rechne 2 hoch 10 mit Python aus", botId: bot.id })
  ).text();
  expect(chatCalls()).toHaveLength(1);
  expect(JSON.stringify(chatCalls()[0]?.body)).toContain(
    "personal Linux cloud computer",
  );
});
