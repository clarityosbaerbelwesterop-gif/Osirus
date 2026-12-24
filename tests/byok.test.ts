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
const { GET: codeModels } = await import("../src/app/api/models/code/route");
const { GET: agentModels } = await import("../src/app/api/models/route");
const { POST: startRun } = await import("../src/app/api/runtime/route");
const { RuntimeRepository } = await import("../src/lib/runtime/repository");
const { deriveRunView } = await import("../src/lib/ui/run-view");

const OWN_KEY = "sk-own-test-key-1234567890ABCD";

let db: TestDatabase;
let tenant: TestIdentity;
let calls: Array<{ url: string; auth: string | null; model: string | null }>;
let ownKeyAccepted: boolean;
/** The provider's answer to a call on the person's key, when it refuses. */
let ownCallRefusal: number | null;

/** A streamed answer; `cost` is what the provider reports it billed. */
function sse(text: string, cost?: number) {
  const usage = { prompt_tokens: 30, completion_tokens: 6, cost };
  return new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [], usage })}\n\n` +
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
  ownCallRefusal = null;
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
        return ownCallRefusal
          ? new Response('{"error":{"message":"refused"}}', {
              status: ownCallRefusal,
            })
          : // The person's provider bills them (and says so, as OpenRouter does).
            sse("Antwort über deinen eigenen Schlüssel.", 0.02);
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

type ListedModel = { id: string; name: string; own?: true };

async function listedCodeModels(list: () => Promise<Response> = codeModels) {
  const response = await list();
  expect(response.status).toBe(200);
  return ((await response.json()) as { models: ListedModel[] }).models;
}

describe("own keys in Code and Agents runs", () => {
  it("are listed in the Code and Agents pickers, marked as the person's own", async () => {
    // Arrange
    await paidPlan();
    expect((await save("own-openai", OWN_KEY)).status).toBe(201);

    // Act
    const models = await listedCodeModels();

    // Assert: the chat models of the key, not its embedding model
    const own = models.filter((model) => model.own);
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((model) => model.id.startsWith("m_"))).toBe(true);
    expect(own.some((model) => /embedding/i.test(model.name))).toBe(false);
    const agents = await listedCodeModels(agentModels);
    expect(
      agents.filter((model) => model.own).map((model) => model.id),
    ).toEqual(own.map((model) => model.id));
  });

  it("are not listed once the plan is free again", async () => {
    // Arrange: a key saved on Pro, then the subscription ended
    await paidPlan();
    await save("own-openai", OWN_KEY);
    await db.raw(
      "delete from osirus.billing_subscriptions where user_id = $1",
      [tenant.userId],
    );
    resetOwnKeyModelCache();

    // Act
    const models = await listedCodeModels();

    // Assert
    expect(models.some((model) => model.own)).toBe(false);
  });

  it("run a picked own-key model on the person's key and charge nothing", async () => {
    // Arrange
    await paidPlan();
    await save("own-openai", OWN_KEY);
    const pick = (await listedCodeModels()).find(
      (model) => model.own && /^gpt[- ]?6$/i.test(model.name.trim()),
    );
    expect(pick).toBeTruthy();
    calls = [];

    // Act
    const response = await startRun(
      browser("/api/runtime", {
        method: "POST",
        body: JSON.stringify({
          objective: "Antworte nur mit dem Wort OK.",
          requestId: crypto.randomUUID(),
          surface: "ai",
          modelId: pick!.id,
        }),
      }),
    );
    const runId = response.headers.get("X-Osirus-Run-Id");
    await response.text();

    // Assert: pinned to the key, every model call on it, nothing charged
    expect(response.status).toBe(200);
    expect(response.headers.get("X-Osirus-Model-Fallback")).toBeNull();
    const [run] = await db.raw<{ pinned: string | null }>(
      "select input->>'pinnedModel' as pinned from osirus.runs where id = $1::uuid",
      [runId],
    );
    expect(run?.pinned).toBe("own-openai:gpt-6");
    const answered = calls.filter((call) =>
      call.url.endsWith("/chat/completions"),
    );
    expect(answered[0]).toMatchObject({
      url: "https://api.openai.com/v1/chat/completions",
      auth: `Bearer ${OWN_KEY}`,
      model: "gpt-6",
    });
    // The key goes to its provider alone, and a model picked on it never
    // moves to a shared one (whose free calls would count a shadow price).
    expect(
      answered.every(
        (call) =>
          call.url === "https://api.openai.com/v1/chat/completions" &&
          call.auth === `Bearer ${OWN_KEY}`,
      ),
    ).toBe(true);
    const [spent] = await db.raw<{ cost: string | null; calls: string }>(
      `select sum(estimated_cost_usd)::text as cost, count(*)::text as calls
         from osirus.model_calls where run_id = $1::uuid`,
      [runId],
    );
    // Planning (routing) and the stage both reached the key: without it a
    // call fails before any request is sent, as provider_not_configured.
    const recorded = await db.raw<{ role: string; error: string | null }>(
      `select logical_role as role, error_code as error
         from osirus.model_calls where run_id = $1::uuid`,
      [runId],
    );
    const roles = recorded.map((row) => row.role);
    expect(roles).toContain("THINKING");
    expect(roles).toContain("STRONG");
    expect(recorded.map((row) => row.error)).not.toContain(
      "provider_not_configured",
    );
    expect(Number(spent?.calls)).toBeGreaterThan(0);
    expect(Number(spent?.cost ?? 0)).toBe(0);
  });

  it.each([
    [
      401,
      "Dein eigener Schlüssel wurde vom Anbieter abgelehnt. Prüfe ihn unter Einstellungen → Eigene Schlüssel oder wähle ein anderes Modell.",
    ],
    [
      402,
      "Bei deinem Anbieter ist für deinen eigenen Schlüssel kein Guthaben mehr vorhanden. Lade dort auf oder wähle ein anderes Modell.",
    ],
  ])(
    "tell the person in words they can act on when their provider answers %i",
    async (refusal, message) => {
      // Arrange
      await paidPlan();
      await save("own-openai", OWN_KEY);
      const pick = (await listedCodeModels()).find(
        (model) => model.own && /^gpt[- ]?6$/i.test(model.name.trim()),
      );
      ownCallRefusal = refusal;

      // Act
      const response = await startRun(
        browser("/api/runtime", {
          method: "POST",
          body: JSON.stringify({
            objective: "Antworte nur mit dem Wort OK.",
            requestId: crypto.randomUUID(),
            surface: "ai",
            modelId: pick!.id,
          }),
        }),
      );
      const runId = response.headers.get("X-Osirus-Run-Id");
      await response.text();

      // Assert: the run failed, and its screen says what the person can do
      const snapshot = await new RuntimeRepository(tenant.userId).getSnapshot(
        runId!,
      );
      expect(snapshot.run.status).toBe("failed");
      expect(deriveRunView(snapshot).failure?.message).toBe(message);
    },
  );
});
