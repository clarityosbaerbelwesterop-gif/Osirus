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

// Owner's decisions 2026-12-08, through the real start route and schema.
// A paid plan's Code task without a chosen model runs in Hybrid: GPT-6
// Astra for analysis and review, GPT-6.1 Sol for the steps. On Ultra 100 and
// Ultra 200 the picker also offers Ultra: Claude Fable 5.2 and GPT-6.2 Astra
// plan and review, the newest Claude Opus codes, Grok and GPT-6.1 Sol answer
// the other steps. Every stage (resumed ones too) keeps the run's mode.
// The free plan has no mode: its task runs on the small paid model the plan
// includes, with the free models behind it.
// Owner's decision 2026-12-15: the picker offers Auto (which runs Hybrid
// where it can) and Osirus Standard, one model for the whole run; Hybrid has
// no entry of its own.

const state = vi.hoisted(() => ({
  user: null as { id: string; email: string; name: string } | null,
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

const { POST } = await import("../src/app/api/runtime/route");
const { GET: codeModels } = await import("../src/app/api/models/code/route");
const { codeModePublicId, codeStandardPublicId } =
  await import("../src/lib/gateway/code-modes");
const { resetGatewayModelCache } = await import("../src/lib/gateway/models");
const { UNOROUTER_QUOTA_PER_USD } =
  await import("../src/lib/gateway/provider-credit");

const ASTRA = "unorouter:gpt-6-astra";
const SOL61 = "unorouter:gpt-6.1-sol";
const ASTRA62 = "unorouter:gpt-6.2-astra";
const GROK47 = "unorouter:grok-4.7";
const LUNA = "unorouter:gpt-5.6-luna";
const NEMOTRON = "nvidia:nvidia/nemotron-3-ultra-550b-a55b";
const FABLE = "openrouter:anthropic/claude-fable-5.2";
const OPUS55 = "openrouter:anthropic/claude-opus-5.5";
const ENV = [
  "UNOROUTER_API_KEY",
  "UNOROUTER_ACCESS_TOKEN",
  "NVIDIA_API_KEY",
  "OPENROUTER_API_KEY",
  "OPENROUTER_MANAGEMENT_KEY",
] as const;
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));

let db: TestDatabase;
let tenant: TestIdentity;
let asked: Array<{ host: string; model: string }>;
/** Models whose answers fail (HTTP 503). */
let failing: Set<string>;
/** UnoRouter's account is empty: every paid call is refused. */
let unoRouterEmpty: boolean;

/** For each call the empty account refused: who answered in the end. */
function answeredAfterRefusal(calls: typeof asked) {
  return calls.flatMap((call, at) =>
    call.host === "api.unorouter.com"
      ? [
          calls.slice(at).find((next) => next.host !== "api.unorouter.com")
            ?.host,
        ]
      : [],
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
    `hybrid-${Math.random().toString(36).slice(2, 8)}`,
  );
  state.identity = tenant;
  state.user = {
    id: tenant.userId,
    email: "hybrid@example.test",
    name: "Hybrid",
  };
  process.env.UNOROUTER_API_KEY = "uno-key";
  process.env.UNOROUTER_ACCESS_TOKEN = "uno-access-token";
  process.env.NVIDIA_API_KEY = "nv-key";
  // OpenRouter (Claude for Ultra) only where a test turns it on.
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_MANAGEMENT_KEY;
  resetGatewayModelCache();
  asked = [];
  failing = new Set();
  unoRouterEmpty = false;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/models"))
        return Response.json({
          data:
            url.hostname === "api.unorouter.com"
              ? [
                  { id: "gpt-6-astra" },
                  { id: "gpt-6.1-sol" },
                  { id: "gpt-6.2-astra" },
                  { id: "grok-4.7" },
                  { id: "gpt-5.6-luna" },
                ]
              : url.hostname === "openrouter.ai"
                ? [
                    { id: "anthropic/claude-fable-5.2" },
                    { id: "anthropic/claude-opus-5" },
                    { id: "anthropic/claude-opus-5.5" },
                  ]
                : [{ id: "nvidia/nemotron-3-ultra-550b-a55b" }],
        });
      if (url.pathname === "/api/user/self")
        return Response.json({
          success: true,
          data: { quota: 20 * UNOROUTER_QUOTA_PER_USD, used_quota: 0 },
        });
      // OpenRouter answers its balance for a management key only.
      if (url.pathname === "/api/v1/credits")
        return new Headers(init?.headers).get("authorization") ===
          "Bearer or-management-key"
          ? Response.json({ data: { total_credits: 20, total_usage: 0 } })
          : new Response('{"error":"forbidden"}', { status: 403 });
      if (url.pathname.endsWith("/chat/completions")) {
        const body = JSON.parse(String(init?.body)) as { model: string };
        asked.push({ host: url.hostname, model: body.model });
        if (unoRouterEmpty && url.hostname === "api.unorouter.com")
          return Response.json(
            {
              error: {
                code: "insufficient_user_quota",
                message: "user quota is not enough",
              },
            },
            { status: 403 },
          );
        if (failing.has(body.model))
          return new Response('{"error":"overloaded"}', { status: 503 });
        const usage = { prompt_tokens: 40, completion_tokens: 8 };
        return new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content: "OK" } }] })}\n\n` +
            `data: ${JSON.stringify({ choices: [], usage })}\n\n` +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return new Response("not found", { status: 404 });
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetGatewayModelCache();
});

async function paidPlan(plan = "pro") {
  await db.raw(
    `insert into osirus.billing_subscriptions
       (stripe_subscription_id, user_id, stripe_customer_id, plan, status)
     values ($1, $2, $3, $4, 'active')`,
    [`sub_${tenant.userId}`, tenant.userId, `cus_${tenant.userId}`, plan],
  );
}

/** OpenRouter's key and the management key that reads its balance. */
function openRouterOn() {
  process.env.OPENROUTER_API_KEY = "or-key";
  process.env.OPENROUTER_MANAGEMENT_KEY = "or-management-key";
  resetGatewayModelCache();
}

type Mode = {
  id: string;
  pin: string;
  roles: Record<string, string[]>;
  fallbacks: Record<string, string[]>;
};

async function startCodeTask(model?: string) {
  const response = await POST(
    new Request("https://osirus.test/api/runtime", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://osirus.test",
      },
      body: JSON.stringify({
        objective: "Die Tests schlagen fehl. Behebe den Fehler.",
        requestId: crypto.randomUUID(),
        surface: "coding",
        coding: {
          repository: "osirus:demo",
          branch: "main",
          ...(model ? { model } : {}),
        },
      }),
    }),
  );
  await response.text();
  expect(response.status).toBe(200);
  const runId = response.headers.get("X-Osirus-Run-Id");
  const fallback = response.headers.get("X-Osirus-Model-Fallback");
  const [run] = await db.raw<{ pinned: string | null; mode: Mode | null }>(
    `select input->>'pinnedModel' as pinned, input->'codeMode' as mode
       from osirus.runs where id = $1::uuid`,
    [runId],
  );
  const stages = await db.raw<{ pinned: string | null; mode: Mode | null }>(
    `select input->>'pinnedModel' as pinned, input->'codeMode' as mode
       from osirus.run_stages where run_id = $1::uuid`,
    [runId],
  );
  const calls = await db.raw<{ role: string; model: string }>(
    `select logical_role as role, model
       from osirus.model_calls where run_id = $1::uuid`,
    [runId],
  );
  return { run, stages, calls, fallback };
}

/** The modes Code's picker offers, by name, and whether they lead it. */
async function pickerModes() {
  const response = await codeModels();
  const body = (await response.json()) as {
    models: Array<{ id: string; name: string; mode?: boolean }>;
    featuredIds: string[];
  };
  const modes = body.models.filter((model) => model.mode);
  return {
    names: modes.map((model) => model.name),
    lead: body.featuredIds.slice(0, modes.length),
    ids: modes.map((model) => model.id),
  };
}

const STEP_ROLES = ["CODING", "STRONG", "FAST", "RESEARCH", "MATH"];
const PLAN_ROLES = ["THINKING", "VERIFY"];

describe("a paid plan's Code task without a chosen model", () => {
  it("runs in Hybrid: analysis and review on GPT-6 Astra, every stage's steps on GPT-6.1 Sol", async () => {
    // Arrange
    await paidPlan();

    // Act
    const { run, stages, calls, fallback } = await startCodeTask();

    // Assert
    expect(fallback).toBeNull();
    expect(run?.pinned).toBe(ASTRA);
    expect(run?.mode).toEqual({
      id: "hybrid",
      pin: ASTRA,
      roles: {
        THINKING: [ASTRA],
        VERIFY: [ASTRA],
        CODING: [SOL61],
        STRONG: [SOL61],
        FAST: [SOL61],
        RESEARCH: [SOL61],
        MATH: [SOL61],
      },
      fallbacks: {},
    });
    expect(stages.length).toBeGreaterThan(0);
    expect(stages.every((stage) => stage.pinned === ASTRA)).toBe(true);
    expect(stages.every((stage) => stage.mode?.id === "hybrid")).toBe(true);
    expect(stages.map((stage) => stage.mode)).toEqual(
      stages.map(() => run?.mode),
    );
    // The task analysis went to the planner first.
    expect(asked[0]).toEqual({
      host: "api.unorouter.com",
      model: "gpt-6-astra",
    });
    // Analysis and review on the planner; the stage's steps (here the
    // general arm's STRONG decisions) on the executor.
    const steps = calls.filter((call) => STEP_ROLES.includes(call.role));
    const planning = calls.filter((call) => PLAN_ROLES.includes(call.role));
    expect(planning.length).toBeGreaterThan(0);
    expect(planning.every((call) => call.model === ASTRA)).toBe(true);
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.every((call) => call.model === SOL61)).toBe(true);
    expect(asked).toContainEqual({
      host: "api.unorouter.com",
      model: "gpt-6.1-sol",
    });
  });

  it("runs in Hybrid while UnoRouter's balance cannot be read", async () => {
    // Arrange: no access token (production until it is saved)
    await paidPlan();
    delete process.env.UNOROUTER_ACCESS_TOKEN;

    // Act
    const { run } = await startCodeTask();
    const picker = await pickerModes();

    // Assert
    expect(run?.mode?.id).toBe("hybrid");
    expect(run?.pinned).toBe(ASTRA);
    expect(picker.names).toEqual(["Osirus Standard"]);
  });

  it("goes on with another service when UnoRouter's account turns out empty, and the next run starts there", async () => {
    // Arrange
    await paidPlan();
    delete process.env.UNOROUTER_ACCESS_TOKEN;
    unoRouterEmpty = true;

    // Act
    const first = await startCodeTask();
    const during = [...asked];
    const second = await startCodeTask();
    const after = asked.slice(during.length);

    // Assert: every refusal ends with an answer of another service
    const refusals = answeredAfterRefusal(during);
    expect(first.run?.mode?.id).toBe("hybrid");
    expect(refusals.length).toBeGreaterThan(0);
    expect(new Set(refusals)).toEqual(new Set(["integrate.api.nvidia.com"]));
    expect(second.run?.mode).toBeNull();
    expect(second.run?.pinned).toBe(NEMOTRON);
    expect(after.length).toBeGreaterThan(0);
    expect(after.some((call) => call.host === "api.unorouter.com")).toBe(false);
  });

  it("runs Osirus Standard on one of the plan's paid top models", async () => {
    // Arrange
    await paidPlan();

    // Act
    const { run } = await startCodeTask(codeStandardPublicId());

    // Assert
    expect(run?.mode).toBeNull();
    expect(run?.pinned).toBe(SOL61);
  });

  it("offers Osirus Standard first in the picker, and neither Hybrid nor Ultra", async () => {
    // Arrange
    await paidPlan();
    openRouterOn();

    // Act
    const picker = await pickerModes();

    // Assert
    expect(picker.names).toEqual(["Osirus Standard"]);
    expect(picker.lead).toEqual(picker.ids);
  });

  it("runs in Hybrid when Ultra is asked for on Pro, and says the choice was not available", async () => {
    // Arrange
    await paidPlan();
    openRouterOn();

    // Act
    const { run, fallback } = await startCodeTask(codeModePublicId("ultra"));

    // Assert
    expect(fallback).toBe("unavailable");
    expect(run?.mode?.id).toBe("hybrid");
    expect(run?.pinned).toBe(ASTRA);
    expect(asked[0]).toEqual({
      host: "api.unorouter.com",
      model: "gpt-6-astra",
    });
  });
});

describe("a paid plan's Code task in Osirus Standard", () => {
  it("runs on one model for the whole run, never in Hybrid", async () => {
    // Arrange: everything Hybrid needs is there
    await paidPlan();
    openRouterOn();

    // Act
    const { run, stages, calls, fallback } = await startCodeTask(
      codeStandardPublicId(),
    );

    // Assert
    expect(fallback).toBeNull();
    expect(run?.mode).toBeNull();
    expect(run?.pinned).toBeTruthy();
    // The task analysis went to the run's model, not to Hybrid's planner.
    expect(`${asked[0]?.host}`).not.toBe("");
    expect(run?.pinned?.endsWith(`:${asked[0]?.model}`)).toBe(true);
    expect(stages.length).toBeGreaterThan(0);
    expect(stages.every((stage) => stage.mode === null)).toBe(true);
    expect(stages.every((stage) => stage.pinned === run?.pinned)).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((call) => call.model === run?.pinned)).toBe(true);
  });
});

describe("an Ultra plan's Code task in Ultra", () => {
  it("is offered after Osirus Standard in the picker", async () => {
    // Arrange
    await paidPlan("ultra_100");
    openRouterOn();

    // Act
    const picker = await pickerModes();

    // Assert
    expect(picker.names).toEqual([
      "Osirus Standard",
      "Ultra · Fable, Astra, Opus, Grok, Sol",
    ]);
    expect(picker.lead).toEqual(picker.ids);
  });

  it("plans with Fable and Astra, codes on the newest Opus, and keeps the mode on every stage", async () => {
    // Arrange
    await paidPlan("ultra_200");
    openRouterOn();

    // Act
    const { run, stages, calls, fallback } = await startCodeTask(
      codeModePublicId("ultra"),
    );

    // Assert
    expect(fallback).toBeNull();
    expect(run?.pinned).toBe(FABLE);
    expect(run?.mode).toEqual({
      id: "ultra",
      pin: FABLE,
      roles: {
        THINKING: [FABLE, ASTRA62],
        VERIFY: [ASTRA62, FABLE],
        CODING: [OPUS55],
        STRONG: [SOL61],
        FAST: [GROK47],
        RESEARCH: [GROK47],
        MATH: [SOL61],
      },
      fallbacks: {
        CODING: [SOL61, GROK47],
        STRONG: [OPUS55, GROK47],
        FAST: [SOL61, OPUS55],
        RESEARCH: [SOL61, OPUS55],
        MATH: [OPUS55, GROK47],
      },
    });
    expect(stages.length).toBeGreaterThan(0);
    expect(stages.map((stage) => stage.mode)).toEqual(
      stages.map(() => run?.mode),
    );
    // Fable drafts first, on OpenRouter (Claude never goes through UnoRouter).
    expect(asked[0]).toEqual({
      host: "openrouter.ai",
      model: "anthropic/claude-fable-5.2",
    });
    expect(
      asked.filter((call) => call.model.includes("claude")),
    ).not.toContainEqual(
      expect.objectContaining({ host: "api.unorouter.com" }),
    );
    // Planning and review on the two planners only; each step on its role's
    // model.
    const planning = calls.filter((call) => PLAN_ROLES.includes(call.role));
    expect(planning.length).toBeGreaterThan(0);
    expect(
      planning.every((call) => [FABLE, ASTRA62].includes(call.model)),
    ).toBe(true);
    const steps = calls.filter((call) => STEP_ROLES.includes(call.role));
    expect(steps.length).toBeGreaterThan(0);
    expect(
      steps.every((call) => run?.mode?.roles[call.role]?.[0] === call.model),
    ).toBe(true);
  });

  it("hands the task analysis to GPT-6.2 Astra when Fable fails", async () => {
    // Arrange
    await paidPlan("ultra_100");
    openRouterOn();
    failing.add("anthropic/claude-fable-5.2");

    // Act
    const { run } = await startCodeTask(codeModePublicId("ultra"));

    // Assert
    expect(run?.mode?.id).toBe("ultra");
    expect(asked.slice(0, 2)).toEqual([
      { host: "openrouter.ai", model: "anthropic/claude-fable-5.2" },
      { host: "api.unorouter.com", model: "gpt-6.2-astra" },
    ]);
  });

  it("runs in Hybrid while OpenRouter's balance is unknown, and is not offered", async () => {
    // Arrange: OpenRouter's inference key only, no management key
    await paidPlan("ultra_100");
    openRouterOn();
    delete process.env.OPENROUTER_MANAGEMENT_KEY;

    // Act
    const picker = await pickerModes();
    const { run, fallback } = await startCodeTask(codeModePublicId("ultra"));

    // Assert
    expect(picker.names).toEqual(["Osirus Standard"]);
    expect(fallback).toBe("unavailable");
    expect(run?.mode?.id).toBe("hybrid");
  });
});

describe("a free plan's Code task", () => {
  it("never runs in a mode and is offered only Osirus Standard, even with the balances known", async () => {
    // Arrange
    openRouterOn();

    // Act
    const picker = await pickerModes();
    const { run } = await startCodeTask(codeModePublicId("ultra"));

    // Assert
    expect(picker.names).toEqual(["Osirus Standard"]);
    expect(run?.mode).toBeNull();
    expect(run?.pinned).toBe(LUNA);
  });

  it("runs on the small paid model the plan includes, not on a free one that may not answer", async () => {
    // Act
    const { run, calls } = await startCodeTask();

    // Assert: never one of the larger paid ones
    expect(run?.pinned).toBe(LUNA);
    expect(calls.length).toBeGreaterThan(0);
    expect(new Set(calls.map((call) => call.model))).toEqual(new Set([LUNA]));
  });

  it("goes on with the free models when that one cannot be paid, and the next run starts there", async () => {
    // Arrange
    unoRouterEmpty = true;

    // Act
    const first = await startCodeTask();
    const during = [...asked];
    const second = await startCodeTask();
    const after = asked.slice(during.length);

    // Assert
    // Off the list by then, the pin is still one the plan includes.
    const refused = await db.raw(
      `select id from osirus.run_attempts
        where failure_class = 'provider_model_not_in_plan'`,
    );
    expect(first.run?.pinned).toBe(LUNA);
    // Every refusal ends with an answer of a free model.
    expect(new Set(answeredAfterRefusal(during))).toEqual(
      new Set(["integrate.api.nvidia.com"]),
    );
    expect(refused).toEqual([]);
    expect(second.run?.pinned).toBe(NEMOTRON);
    expect(after.length).toBeGreaterThan(0);
    expect(after.some((call) => call.host === "api.unorouter.com")).toBe(false);
  });
});
