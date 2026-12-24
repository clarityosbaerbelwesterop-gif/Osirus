import { randomBytes } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

// A cloud agent on a model of the person's own key: every call goes to their
// provider, and nothing counts against their plan. The real start, runtime
// and coding arm; stubbed is what answers on the network.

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

const { POST: saveKey } =
  await import("../src/app/api/account/provider-keys/route");
const { GET: codeModels } = await import("../src/app/api/models/code/route");
const { startCloudAgent } = await import("../src/lib/cloud-agents/start");
const { cloudAgentDetail } = await import("../src/lib/cloud-agents/detail");
const { resetGatewayModelCache } = await import("../src/lib/gateway/models");
const { resetOwnKeyModelCache } = await import("../src/lib/byok/store");

const OWN_KEY = "sk-own-test-key-1234567890ABCD";
const COMPLETIONS = "https://api.openai.com/v1/chat/completions";

let db: TestDatabase;
let tenant: TestIdentity;
let calls: Array<{ url: string; auth: string | null; model: string | null }>;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  tenant = await db.seedTenant("cloud-own-key");
  holder.identity = tenant;
  holder.user = { id: tenant.userId, email: "own@example.test", name: "O" };
  process.env.OPENROUTER_API_KEY = "or-operator-key";
  resetGatewayModelCache();
  resetOwnKeyModelCache();
  await db.raw(
    `insert into osirus.billing_subscriptions
       (stripe_subscription_id, user_id, stripe_customer_id, plan, status)
     values ($1, $2, $3, 'pro', 'active')`,
    [`sub_${tenant.userId}`, tenant.userId, `cus_${tenant.userId}`],
  );
  calls = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body =
        typeof init?.body === "string" && init.body.startsWith("{")
          ? (JSON.parse(init.body) as { model?: string })
          : null;
      calls.push({
        url,
        auth: new Headers(init?.headers).get("authorization"),
        model: body?.model ?? null,
      });
      if (url === "https://api.openai.com/v1/models")
        return Response.json({ data: [{ id: "gpt-6" }] });
      if (url.endsWith("/models"))
        return Response.json({
          data: [
            {
              id: "qwen/qwen3-235b-a22b:free",
              pricing: { prompt: "0", completion: "0" },
            },
          ],
        });
      if (url === COMPLETIONS) {
        const answer = JSON.stringify({
          action: "RESPOND",
          summary: "Fertig",
          answer: "Der Vergleich ist fertig.",
        });
        return new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\n` +
            // The person's provider bills them, and says so.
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

it("works on the person's own key alone, and costs their plan nothing", async () => {
  // Arrange: a key saved in the settings, and its model picked in the start box
  const saved = await saveKey(
    new Request("https://osirus.test/api/account/provider-keys", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://osirus.test",
      },
      body: JSON.stringify({ provider: "own-openai", key: OWN_KEY }),
    }),
  );
  expect(saved.status).toBe(201);
  const { models } = (await (await codeModels()).json()) as {
    models: Array<{ id: string; own?: true }>;
  };
  const pick = models.find((model) => model.own)!;
  calls = [];

  // Act
  const started = await startCloudAgent({
    identity: tenant,
    user: { email: "own@example.test" },
    requestId: crypto.randomUUID(),
    goal: "Vergleiche drei Anbieter.",
    repository: null,
    settings: { permission: "autonomous", model: pick.id, effort: null },
  });
  if (!started.ok) throw new Error(started.message);
  await started.work!();

  // Assert: the run is pinned to the key, and no other model was asked
  const agent = (await cloudAgentDetail(tenant, started.cloudAgentId))!;
  expect(agent.model).toBe(pick.id);
  const [run] = await db.raw<{ pinned: string }>(
    "select input->>'pinnedModel' as pinned from osirus.runs where id = $1",
    [agent.runId],
  );
  expect(run!.pinned).toBe("own-openai:gpt-6");
  const asked = calls.filter((call) => call.url.includes("/chat/completions"));
  expect(asked.length).toBeGreaterThan(0);
  expect(asked).toEqual(
    asked.map(() => ({
      url: COMPLETIONS,
      auth: `Bearer ${OWN_KEY}`,
      model: "gpt-6",
    })),
  );
  const [spent] = await db.raw<{ calls: number; cost: number }>(
    `select count(*)::int as calls,
            coalesce(sum(estimated_cost_usd), 0)::float as cost
       from osirus.model_calls where run_id = $1`,
    [agent.runId],
  );
  expect(spent!.calls).toBeGreaterThan(0);
  expect(spent!.cost).toBe(0);
});
