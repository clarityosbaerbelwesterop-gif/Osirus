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
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import type { ModelProvider } from "../src/lib/models/provider";

// The plan's budget pays for Osirus' models. A call on the person's own key
// is billed by their provider, so a used-up budget ends the work on Osirus'
// models and not the work: chat, bots, Code and Cloud Agents carry on with
// that key alone. The real routes, start and guard; stubbed is what answers
// on the network.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  user: null as null | { id: string; email: string; name: string },
  identity: null as TestIdentity | null,
}));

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
vi.mock("@/lib/auth/server", () => ({
  authConfigured: true,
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

process.env.OSIRUS_CONNECTOR_KEY = randomBytes(32).toString("hex");
const { env } = await import("../src/lib/env");
env.OSIRUS_CONNECTOR_KEY = process.env.OSIRUS_CONNECTOR_KEY;

const { saveOwnKey, resetOwnKeyModelCache } =
  await import("../src/lib/byok/store");
const { POST: chat } = await import("../src/app/api/chat/stream/route");
const { POST: code } = await import("../src/app/api/runtime/route");
const { GET: quota } = await import("../src/app/api/billing/quota/route");
const { startCloudAgent } = await import("../src/lib/cloud-agents/start");
const { cloudAgentDetail } = await import("../src/lib/cloud-agents/detail");
const { botAnswer } = await import("../src/lib/gateway/answer");
const { readImage } = await import("../src/lib/attachments/vision");
const { createAgent } = await import("../src/lib/agents/store");
const { resetGatewayModelCache } = await import("../src/lib/gateway/models");
const { resetAnswerCache } = await import("../src/lib/gateway/cache");
const { quotaGuardedProvider } = await import("../src/lib/billing/enforce");
const { quotaStatus } = await import("../src/lib/billing/quota");

const OWN_KEY = "sk-own-test-key-1234567890ABCD";
const OWN = "https://api.openai.com/v1/chat/completions";
const HINT = "Mit einem eigenen Schlüssel arbeitest du sofort weiter";

let db: TestDatabase;
let tenant: TestIdentity;
let asked: Array<{ url: string; auth: string | null }>;
let answer: string;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  tenant = await db.seedTenant(
    `carry-on-${Math.random().toString(36).slice(2, 8)}`,
  );
  holder.identity = tenant;
  holder.user = { id: tenant.userId, email: "own@example.test", name: "O" };
  process.env.OPENROUTER_API_KEY = "or-operator-key";
  resetGatewayModelCache();
  resetOwnKeyModelCache();
  resetAnswerCache();
  asked = [];
  answer = "Das ist die Antwort.";
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://api.openai.com/v1/models")
        return Response.json({ data: [{ id: "gpt-6" }] });
      if (url.endsWith("/models"))
        return Response.json({
          data: [
            {
              id: "openai/gpt-6",
              pricing: { prompt: "0.000001", completion: "0.00001" },
            },
            {
              id: "qwen/qwen3-235b-a22b:free",
              pricing: { prompt: "0", completion: "0" },
            },
          ],
        });
      if (url.includes("/chat/completions")) {
        asked.push({
          url,
          auth: new Headers(init?.headers).get("authorization"),
        });
        return new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\n` +
            `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 6, cost: 0.02 } })}\n\n` +
            "data: [DONE]\n\n",
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      return new Response("not here", { status: 404 });
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.OPENROUTER_API_KEY;
});

async function paidPlan() {
  await db.raw(
    `insert into osirus.billing_subscriptions
       (stripe_subscription_id, user_id, stripe_customer_id, plan, status)
     values ($1, $2, $3, 'pro', 'active')`,
    [`sub_${tenant.userId}`, tenant.userId, `cus_${tenant.userId}`],
  );
}

/** Both windows are used up, on Osirus' models. */
async function budgetSpent() {
  await db.raw(
    `insert into osirus.model_calls
       (organization_id, workspace_id, provider, model, logical_role, status,
        estimated_cost_usd, request_metadata)
     values ($1, $2, 'openrouter', 'openai/gpt-6', 'STRONG', 'completed', 500, $3::jsonb)`,
    [
      tenant.organizationId,
      tenant.workspaceId,
      JSON.stringify({ userId: tenant.userId }),
    ],
  );
}

const ownKey = () => saveOwnKey(tenant, "own-openai", OWN_KEY);

const post = (url: string, body: unknown) =>
  new Request(`https://osirus.test${url}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: "https://osirus.test",
    },
    body: JSON.stringify(body),
  });

const say = (extra: Record<string, unknown> = {}) =>
  chat(
    post("/api/chat/stream", {
      message: "Erkläre mir den Unterschied zwischen Miete und Pacht.",
      ...extra,
    }),
  );

const startCode = (model?: string) =>
  code(
    post("/api/runtime", {
      objective: "Die Tests schlagen fehl. Behebe den Fehler.",
      requestId: crypto.randomUUID(),
      surface: "coding",
      coding: {
        repository: "osirus:demo",
        branch: "main",
        ...(model ? { model } : {}),
      },
    }),
  );

const startAgent = () =>
  startCloudAgent({
    identity: tenant,
    user: { email: "own@example.test" },
    requestId: crypto.randomUUID(),
    goal: "Vergleiche drei Anbieter.",
    repository: null,
    settings: { permission: "autonomous", model: null, effort: null },
  });

/** Everything asked for so far went to the person's provider, on their key. */
function onlyOnTheOwnKey() {
  expect(asked.length).toBeGreaterThan(0);
  expect(asked).toEqual(
    asked.map(() => ({ url: OWN, auth: `Bearer ${OWN_KEY}` })),
  );
}

async function costSince() {
  const [sum] = await db.raw<{ cost: number }>(
    `select coalesce(sum(estimated_cost_usd), 0)::float as cost
       from osirus.model_calls where workspace_id = $1`,
    [tenant.workspaceId],
  );
  return sum!.cost - 500;
}

describe("the budget is used up and the person has a key of their own", () => {
  beforeEach(async () => {
    await paidPlan();
    await ownKey();
    await budgetSpent();
  });

  it("answers in the chat on that key, and spends nothing here", async () => {
    const response = await say();
    const stream = await response.text();
    expect(response.status).toBe(200);
    expect(stream).toContain("Das ist die Antwort.");
    onlyOnTheOwnKey();
    expect(await costSince()).toBe(0);
  });

  it("lets a bot answer, alone and in a group", async () => {
    const bot = await createAgent({
      identity: tenant,
      name: "Ada",
      systemPrompt: "Du hilfst.",
      modelId: "openrouter:openai/gpt-6",
    });
    const response = await say({ botId: bot!.id });
    expect(await response.text()).toContain("Das ist die Antwort.");
    const inGroup = await botAnswer({
      identity: tenant,
      user: { email: "own@example.test" },
      bot: { id: bot!.id, name: "Ada", system_prompt: "Du hilfst." },
      content: "Was meinst du?",
      surface: "group",
    });
    expect(inGroup).toMatchObject({ text: "Das ist die Antwort." });
    onlyOnTheOwnKey();
  });

  it("runs a code task on it, whatever was picked, and says so", async () => {
    answer = JSON.stringify({
      action: "RESPOND",
      summary: "Fertig",
      answer: "Der Fehler ist behoben.",
    });
    for (const model of [undefined, "openrouter:openai/gpt-6"]) {
      const response = await startCode(model);
      await response.text();
      expect(response.status).toBe(200);
      expect(response.headers.get("X-Osirus-Model-Fallback")).toBe("own_key");
      const stages = await db.raw<{
        pinned: string;
        mode: unknown;
        auto: unknown;
      }>(
        `select input->>'pinnedModel' as pinned, input->'codeMode' as mode,
                input->'modelAuto' as auto
           from osirus.run_stages where run_id = $1::uuid`,
        [response.headers.get("X-Osirus-Run-Id")],
      );
      expect(stages.length).toBeGreaterThan(0);
      // No team of Osirus' models, and no model to turn to after two minutes.
      expect(stages).toEqual(
        stages.map(() => ({
          pinned: "own-openai:gpt-6",
          mode: null,
          auto: null,
        })),
      );
    }
    onlyOnTheOwnKey();
    expect(await costSince()).toBe(0);
  });

  it("starts a cloud agent on it and works to the end", async () => {
    answer = JSON.stringify({
      action: "RESPOND",
      summary: "Fertig",
      answer: "Der Vergleich ist fertig.",
    });
    const started = await startAgent();
    if (!started.ok) throw new Error(started.message);
    await started.work!();
    const agent = (await cloudAgentDetail(tenant, started.cloudAgentId))!;
    const [run] = await db.raw<{ pinned: string; status: string }>(
      `select input->>'pinnedModel' as pinned, status
         from osirus.runs where id = $1`,
      [agent.runId],
    );
    expect(run).toEqual({ pinned: "own-openai:gpt-6", status: "completed" });
    onlyOnTheOwnKey();
    expect(await costSince()).toBe(0);
  });

  it("reads a picture with it", async () => {
    answer = "Rechnung Nr. 4711 vom 3. März über 120,00 Euro.";
    const reading = await readImage({
      identity: tenant,
      bytes: new Uint8Array([1, 2, 3]),
      mediaType: "image/png",
    });
    expect(reading?.text).toBe(answer);
    onlyOnTheOwnKey();
  });

  it("is shown next to the budget", async () => {
    const body = (await (await quota()).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ allowed: false, ownKeysCarryOn: true });
  });
});

describe("the budget is used up and there is no key", () => {
  it("stops, says when it goes on and names the way past it", async () => {
    await paidPlan();
    await budgetSpent();
    for (const response of [await say(), await startCode()]) {
      expect(response.status).toBe(429);
      const body = (await response.json()) as {
        error: string;
        message: string;
      };
      expect(body.error).toBe("quota_exhausted");
      expect(body.message).toContain("Uhr kannst du weiterarbeiten");
      expect(body.message).toContain(HINT);
    }
    const agent = await startAgent();
    expect(agent).toMatchObject({ ok: false, error: "quota_exhausted" });
    const body = (await (await quota()).json()) as Record<string, unknown>;
    expect(body.ownKeysCarryOn).toBe(false);
    expect(asked).toEqual([]);
  });
});

describe("the free plan", () => {
  it("has no own keys: one kept from an earlier plan opens nothing", async () => {
    await ownKey();
    await budgetSpent();
    const response = await say();
    expect(response.status).toBe(429);
    const body = (await response.json()) as { message: string };
    expect(body.message).not.toContain(HINT);
    expect(asked).toEqual([]);
  });
});

describe("the guard around every model call", () => {
  const now = new Date();
  const spentOn = (plan: "pro" | "free") => async () =>
    quotaStatus({
      plan,
      calls: [{ at: new Date(now.getTime() - 60_000), costUsd: 500 }],
      now,
      upgradable: false,
    });
  const answering = (refs: string[]) =>
    ({
      modelId: () => refs[0],
      modelChain: async () => refs,
      complete: async () => ({ text: "ok", usage: {} }),
    }) as unknown as ModelProvider;
  const call = (refs: string[], plan: "pro" | "free") =>
    quotaGuardedProvider(
      answering(refs),
      tenant.userId,
      spentOn(plan),
    ).complete({ requestId: "r", role: "STRONG", messages: [] });

  it("lets a call on the own key pass, and no chain that can end on ours", async () => {
    await expect(call(["own-openai:gpt-6"], "pro")).resolves.toBeTruthy();
    for (const refs of [
      ["openrouter:openai/gpt-6"],
      ["own-openai:gpt-6", "openrouter:openai/gpt-6"],
    ])
      await expect(call(refs, "pro")).rejects.toMatchObject({
        code: "quota_exhausted",
      });
    await expect(call(["own-openai:gpt-6"], "free")).rejects.toMatchObject({
      code: "quota_exhausted",
    });
  });
});
