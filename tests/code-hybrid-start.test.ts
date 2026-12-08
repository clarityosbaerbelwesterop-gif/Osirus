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

// Owner's decision 2026-12-08, through the real start route and schema: a
// paid plan's Code task without a chosen model runs on a pair, GPT-6 Astra
// for analysis and review, GPT-6.1 Sol for the steps, and every stage
// (resumed ones too) keeps the executor. Until UnoRouter's balance is known
// to pay, and on the free plan, a Code task starts exactly as before.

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
const { resetGatewayModelCache } = await import("../src/lib/gateway/models");
const { UNOROUTER_QUOTA_PER_USD } =
  await import("../src/lib/gateway/provider-credit");

const ASTRA = "unorouter:gpt-6-astra";
const SOL61 = "unorouter:gpt-6.1-sol";
const ENV = [
  "UNOROUTER_API_KEY",
  "UNOROUTER_ACCESS_TOKEN",
  "NVIDIA_API_KEY",
] as const;
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));

let db: TestDatabase;
let tenant: TestIdentity;
let asked: Array<{ host: string; model: string }>;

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
  resetGatewayModelCache();
  asked = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/models"))
        return Response.json({
          data:
            url.hostname === "api.unorouter.com"
              ? [{ id: "gpt-6-astra" }, { id: "gpt-6.1-sol" }]
              : [{ id: "nvidia/nemotron-3-ultra-550b-a55b" }],
        });
      if (url.pathname === "/api/user/self")
        return Response.json({
          success: true,
          data: { quota: 20 * UNOROUTER_QUOTA_PER_USD, used_quota: 0 },
        });
      if (url.pathname.endsWith("/chat/completions")) {
        const body = JSON.parse(String(init?.body)) as { model: string };
        asked.push({ host: url.hostname, model: body.model });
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

async function paidPlan() {
  await db.raw(
    `insert into osirus.billing_subscriptions
       (stripe_subscription_id, user_id, stripe_customer_id, plan, status)
     values ($1, $2, $3, 'pro', 'active')`,
    [`sub_${tenant.userId}`, tenant.userId, `cus_${tenant.userId}`],
  );
}

async function startCodeTask() {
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
        coding: { repository: "osirus:demo", branch: "main" },
      }),
    }),
  );
  await response.text();
  expect(response.status).toBe(200);
  const runId = response.headers.get("X-Osirus-Run-Id");
  const [run] = await db.raw<{
    pinned: string | null;
    executor: string | null;
  }>(
    `select input->>'pinnedModel' as pinned, input->>'executorModel' as executor
       from osirus.runs where id = $1::uuid`,
    [runId],
  );
  const stages = await db.raw<{
    pinned: string | null;
    executor: string | null;
  }>(
    `select input->>'pinnedModel' as pinned, input->>'executorModel' as executor
       from osirus.run_stages where run_id = $1::uuid`,
    [runId],
  );
  const calls = await db.raw<{ role: string; model: string }>(
    `select logical_role as role, model
       from osirus.model_calls where run_id = $1::uuid`,
    [runId],
  );
  return { run, stages, calls };
}

describe("a paid plan's Code task without a chosen model", () => {
  it("runs analysis on GPT-6 Astra and keeps GPT-6.1 Sol as every stage's executor", async () => {
    // Arrange
    await paidPlan();

    // Act
    const { run, stages, calls } = await startCodeTask();

    // Assert
    expect(run).toEqual({ pinned: ASTRA, executor: SOL61 });
    expect(stages.length).toBeGreaterThan(0);
    expect(stages.every((stage) => stage.executor === SOL61)).toBe(true);
    expect(stages.every((stage) => stage.pinned === ASTRA)).toBe(true);
    // The task analysis went to the planner first.
    expect(asked[0]).toEqual({
      host: "api.unorouter.com",
      model: "gpt-6-astra",
    });
    // Analysis and review on the planner; the stage's steps (here the
    // general arm's STRONG decisions) on the executor.
    const steps = calls.filter((call) =>
      ["CODING", "STRONG", "FAST", "RESEARCH", "MATH"].includes(call.role),
    );
    const planning = calls.filter((call) =>
      ["THINKING", "VERIFY"].includes(call.role),
    );
    expect(planning.length).toBeGreaterThan(0);
    expect(planning.every((call) => call.model === ASTRA)).toBe(true);
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.every((call) => call.model === SOL61)).toBe(true);
    expect(asked).toContainEqual({
      host: "api.unorouter.com",
      model: "gpt-6.1-sol",
    });
  });

  it("starts as before while no balance reading says UnoRouter can pay", async () => {
    // Arrange: no access token, so no balance reading (production today)
    await paidPlan();
    delete process.env.UNOROUTER_ACCESS_TOKEN;

    // Act
    const { run, stages } = await startCodeTask();

    // Assert: one model, outside UnoRouter, no executor anywhere
    expect(run?.executor).toBeNull();
    expect(run?.pinned).toBe("nvidia:nvidia/nemotron-3-ultra-550b-a55b");
    expect(stages.every((stage) => stage.executor === null)).toBe(true);
  });
});

describe("a free plan's Code task", () => {
  it("never runs on the pair, even with UnoRouter's balance known", async () => {
    // Act
    const { run } = await startCodeTask();

    // Assert
    expect(run?.executor).toBeNull();
    expect(run?.pinned).toBe("nvidia:nvidia/nemotron-3-ultra-550b-a55b");
  });
});
