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

// Owner's decision 2026-11-30: the Rouge Agent leaves the product. Its
// surface takes no new task and no new turn, on any plan; past tasks stay
// readable; Code is untouched. The route against a real Postgres with every
// migration; the plan comes from modelAccessFor.

const state = vi.hoisted(() => ({
  user: null as { id: string; email: string; name: string } | null,
  identity: null as TestIdentity | null,
  freeOnly: true,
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
vi.mock("@/lib/gateway/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/gateway/access")>()),
  modelAccessFor: async () => ({
    unlimited: false,
    freeOnly: state.freeOnly,
    quota: null,
  }),
}));

const { POST } = await import("../src/app/api/runtime/route");
const { resetGatewayModelCache } = await import("../src/lib/gateway/models");

let db: TestDatabase;
let tenant: TestIdentity;
const OR_MODELS = "https://openrouter.ai/api/v1/models";

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  tenant = await db.seedTenant(
    `rouge-retired-${Math.random().toString(36).slice(2, 8)}`,
  );
  state.identity = tenant;
  state.user = {
    id: tenant.userId,
    email: "retired@example.test",
    name: "Retired",
  };
  process.env.OPENROUTER_API_KEY = "or-test-key";
  resetGatewayModelCache();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    if (String(input) === OR_MODELS)
      return Response.json({
        data: [
          { id: "acme/gratis-70b:free" },
          {
            id: "acme/premium-70b",
            pricing: { prompt: "0.000002", completion: "0.000006" },
          },
        ],
      });
    return new Response("no model calls in this test", { status: 503 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.OPENROUTER_API_KEY;
});

function post(body: Record<string, unknown>) {
  return POST(
    new Request("https://osirus.test/api/runtime", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://osirus.test",
      },
      body: JSON.stringify({
        objective: "Baue eine Landingpage mit Anmeldeformular.",
        requestId: crypto.randomUUID(),
        ...body,
      }),
    }),
  );
}

async function runs() {
  return db.raw<{ id: string }>(
    `select id from osirus.runs where workspace_id = $1`,
    [tenant.workspaceId],
  );
}

async function sessions() {
  return db.raw<{ id: string; surface: string | null }>(
    `select id, surface from osirus.sessions where workspace_id = $1`,
    [tenant.workspaceId],
  );
}

describe("the retired Rouge Agent", () => {
  for (const freeOnly of [true, false])
    it(`takes no new task (${freeOnly ? "free" : "paid"} plan)`, async () => {
      state.freeOnly = freeOnly;
      const response = await post({ surface: "agent", mode: "agent" });
      expect(response.status).toBe(410);
      expect(await response.json()).toEqual({
        error: "surface_retired",
        message: expect.stringContaining("nicht mehr Teil von Osirus"),
      });
      expect(await runs()).toHaveLength(0);
      expect(await sessions()).toHaveLength(0);
    });

  it("takes no new turn in a past task, which stays as it was", async () => {
    state.freeOnly = false;
    const [past] = await db.raw<{ id: string }>(
      `insert into osirus.sessions (organization_id, workspace_id, title, created_by, surface)
       values ($1, $2, 'Früherer Auftrag', $3, 'agent') returning id`,
      [tenant.organizationId, tenant.workspaceId, tenant.userId],
    );
    const again = await post({ surface: "agent", sessionId: past!.id });
    expect(again.status).toBe(410);
    // Nor through another surface: the conversation belongs to its own.
    const other = await post({ surface: "ai", sessionId: past!.id });
    expect(other.status).toBe(409);
    expect(await runs()).toHaveLength(0);
  });

  it("does not come back through a request that names no surface", async () => {
    state.freeOnly = false;
    const response = await post({});
    expect(response.status).toBe(200);
    // The session exists before the answer streams; the run itself is not
    // under test here.
    await response.body?.cancel();
    const list = await sessions();
    expect(list).toHaveLength(1);
    expect(list[0]!.surface).toBe("ai");
  });

  it("leaves Code on the free plan", async () => {
    state.freeOnly = true;
    const response = await post({ surface: "coding" });
    // (This request lacks Code's repository; whatever else it says, it is
    // neither the retirement nor a plan lock.)
    expect([402, 410]).not.toContain(response.status);
    expect(await response.json().catch(() => ({}))).not.toMatchObject({
      error: expect.stringMatching(/surface_retired|plan_required/),
    });
  });
});
