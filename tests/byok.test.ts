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

// Bring your own key (customer review 2026-12-01): a paid plan's own API
// key answers first, billed by the provider, never charged to the quota.

const state = vi.hoisted(() => ({
  user: null as null | { id: string; email: string; name: string },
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

process.env.OSIRUS_CONNECTOR_KEY = randomBytes(32).toString("hex");
const { env } = await import("../src/lib/env");
env.OSIRUS_CONNECTOR_KEY = process.env.OSIRUS_CONNECTOR_KEY;

const { GET: listKeys, POST: saveKey } =
  await import("../src/app/api/account/provider-keys/route");
const { DELETE: deleteKey } =
  await import("../src/app/api/account/provider-keys/[provider]/route");
const { POST: chat } = await import("../src/app/api/chat/stream/route");
const { resetGatewayModelCache } = await import("../src/lib/gateway/models");
const { resetAnswerCache } = await import("../src/lib/gateway/cache");
const { resetOwnKeyModelCache, ownProviderSpecs } =
  await import("../src/lib/byok/store");

const OWN_KEY = "sk-own-test-key-1234567890ABCD";

let db: TestDatabase;
let tenant: TestIdentity;
let calls: Array<{ url: string; auth: string | null; model: string | null }>;
let ownKeyAccepted: boolean;

function sse(text: string) {
  return new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 6 } })}\n\n` +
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
    `byok-${Math.random().toString(36).slice(2, 8)}`,
  );
  state.identity = tenant;
  state.user = { id: tenant.userId, email: "byok@example.test", name: "B" };
  process.env.OPENROUTER_API_KEY = "or-operator-key";
  resetGatewayModelCache();
  resetAnswerCache();
  resetOwnKeyModelCache();
  calls = [];
  ownKeyAccepted = true;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const body = init?.body
        ? (JSON.parse(String(init.body)) as { model?: string })
        : null;
      calls.push({
        url,
        auth: headers.get("authorization"),
        model: body?.model ?? null,
      });
      if (url === "https://api.openai.com/v1/models")
        return ownKeyAccepted
          ? Response.json({
              data: [
                { id: "gpt-6" },
                { id: "gpt-6-mini" },
                { id: "text-embedding-3-large" },
              ],
            })
          : new Response('{"error":"invalid key"}', { status: 401 });
      if (url.endsWith("/models"))
        return Response.json({
          data: [
            {
              id: "qwen/qwen3-235b-a22b:free",
              pricing: { prompt: "0", completion: "0" },
            },
          ],
        });
      if (url === "https://api.openai.com/v1/chat/completions")
        return sse("Antwort über deinen eigenen Schlüssel.");
      return sse("Antwort über Osirus.");
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.OPENROUTER_API_KEY;
});

async function paidPlan(identity: TestIdentity = tenant) {
  await db.raw(
    `insert into osirus.billing_subscriptions
       (stripe_subscription_id, user_id, stripe_customer_id, plan, status)
     values ($1, $2, $3, 'pro', 'active')`,
    [`sub_${identity.userId}`, identity.userId, `cus_${identity.userId}`],
  );
}

function browser(path: string, init: RequestInit = {}) {
  return new Request(`https://osirus.test${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      origin: "https://osirus.test",
      ...(init.headers ?? {}),
    },
  });
}

const save = (provider: string, key: string) =>
  saveKey(
    browser("/api/account/provider-keys", {
      method: "POST",
      body: JSON.stringify({ provider, key }),
    }),
  );

async function ask(message: string) {
  const response = await chat(
    browser("/api/chat/stream", {
      method: "POST",
      body: JSON.stringify({ message }),
    }),
  );
  const text = await response.text();
  return text
    .split("\n\n")
    .filter((chunk) => chunk.startsWith("data: "))
    .map((chunk) => JSON.parse(chunk.slice(6)) as Record<string, unknown>);
}

describe("own keys", () => {
  it("are checked with the provider, sealed, and only their last four characters shown", async () => {
    await paidPlan();
    const response = await save("own-openai", OWN_KEY);
    expect(response.status).toBe(201);
    const body = (await response.json()) as { key: Record<string, unknown> };
    expect(body.key).toMatchObject({
      provider: "own-openai",
      last4: "ABCD",
      models: 2,
    });
    expect(
      calls.find((call) => call.url === "https://api.openai.com/v1/models")
        ?.auth,
    ).toBe(`Bearer ${OWN_KEY}`);

    const [row] = await db.raw<{ key_sealed: string }>(
      "select key_sealed from osirus.provider_keys where user_id = $1",
      [tenant.userId],
    );
    expect(row?.key_sealed.startsWith("v2.")).toBe(true);
    expect(row?.key_sealed).not.toContain(OWN_KEY);
    const listed = await (await listKeys()).text();
    expect(listed).toContain('"last4":"ABCD"');
    expect(listed).not.toContain(OWN_KEY);
  });

  it("are for paid plans; a refused key is not kept", async () => {
    const free = await save("own-openai", OWN_KEY);
    expect(free.status).toBe(402);

    await paidPlan();
    ownKeyAccepted = false;
    const refused = await save("own-openai", OWN_KEY);
    expect(refused.status).toBe(422);
    expect(
      await db.raw("select 1 from osirus.provider_keys where user_id = $1", [
        tenant.userId,
      ]),
    ).toHaveLength(0);
  });

  it("answer first, on the person's key, and count nothing against the quota", async () => {
    await paidPlan();
    expect((await save("own-openai", OWN_KEY)).status).toBe(201);
    calls = [];
    const events = await ask("Erkläre MVCC in zwei Sätzen.");
    const answered = calls.filter((call) =>
      call.url.endsWith("/chat/completions"),
    );
    expect(answered[0]).toMatchObject({
      url: "https://api.openai.com/v1/chat/completions",
      auth: `Bearer ${OWN_KEY}`,
      model: "gpt-6",
    });
    expect(
      events
        .filter((event) => event.type === "text")
        .map((event) => event.text)
        .join(""),
    ).toBe("Antwort über deinen eigenen Schlüssel.");
    const [call] = await db.raw<{ cost: string; own: string }>(
      `select estimated_cost_usd::text as cost,
              response_metadata->>'ownKey' as own
         from osirus.model_calls where request_metadata->>'userId' = $1`,
      [tenant.userId],
    );
    expect(Number(call?.cost)).toBe(0);
    expect(call?.own).toBe("true");
    const [used] = await db.raw<{ last_used_at: string | null }>(
      "select last_used_at from osirus.provider_keys where user_id = $1",
      [tenant.userId],
    );
    expect(used?.last_used_at).not.toBeNull();
  });

  it("are deleted at once, and Osirus answers on its own models again", async () => {
    await paidPlan();
    await save("own-openai", OWN_KEY);
    const removed = await deleteKey(
      browser("/api/account/provider-keys/own-openai", { method: "DELETE" }),
      { params: Promise.resolve({ provider: "own-openai" }) },
    );
    expect(removed.status).toBe(200);
    resetOwnKeyModelCache();
    calls = [];
    await ask("Noch eine Frage");
    expect(
      calls.some((call) => call.url.startsWith("https://api.openai.com")),
    ).toBe(false);
  });

  it("belong to their person alone", async () => {
    await paidPlan();
    await save("own-openai", OWN_KEY);
    const other = await db.seedTenant(
      `byok-other-${Math.random().toString(36).slice(2, 8)}`,
    );
    expect(await ownProviderSpecs(other)).toEqual([]);
    expect(
      await db.queryAs(
        other.userId,
        "select provider from osirus.provider_keys",
      ),
    ).toEqual([]);
  });
});
