import {
  afterAll,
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

// Live 2026-12-07 (trailer run on osirus-ai.com): a model call in the first
// slice of a run outlasted the request. The platform ended POST
// /api/runtime at 300 s ("Task timed out after 300 seconds") with nothing
// checkpointed, and the stage started over from its first step five minutes
// later, when its lease ran out. The loop yields between steps on its own;
// a call still in flight at the request's deadline is now aborted, the
// slice checkpoints, and the run goes on in the background.
//
// The real route against the real schema; the identity provider is mocked,
// and the model never answers until it is aborted.

const state = vi.hoisted(() => ({
  user: null as { id: string; email: string; name: string } | null,
  identity: null as TestIdentity | null,
  calls: 0,
  aborted: 0,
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
const model = vi.hoisted(() => {
  /** A model that answers nothing until its call is aborted. */
  function hang(signal?: AbortSignal): Promise<never> {
    state.calls += 1;
    return new Promise<never>((_, reject) => {
      const stop = () => {
        state.aborted += 1;
        reject(signal?.reason ?? new Error("aborted"));
      };
      if (signal?.aborted) return stop();
      signal?.addEventListener("abort", stop, { once: true });
    });
  }
  // The planner's routing call has a budget of its own and falls back to
  // the heuristic route; it is refused at once so the run reaches a stage.
  function answer(input: { requestId: string; signal?: AbortSignal }) {
    if (input.requestId.endsWith(":routing"))
      return Promise.reject(new Error("no routing model in this test"));
    return hang(input.signal);
  }
  class NeverAnswers {
    modelId() {
      return "test/never-answers";
    }
    async capabilities() {
      return {};
    }
    complete(input: { requestId: string; signal?: AbortSignal }) {
      return answer(input);
    }
    structured(input: { requestId: string; signal?: AbortSignal }) {
      return answer(input);
    }
    async *stream(input: { signal?: AbortSignal }) {
      yield* [];
      await hang(input.signal);
    }
  }
  return { NeverAnswers };
});
vi.mock("../src/lib/models/unorouter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/models/unorouter")>()),
  UnoRouterProvider: model.NeverAnswers,
}));
// The quota check is not what this test is about: a fresh tenant has no plan.
vi.mock("../src/lib/billing/enforce", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/billing/enforce")>()),
  forUser: (provider: unknown) => provider,
}));
vi.mock("../src/lib/gateway/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/gateway/provider")>()),
  GatewayProvider: model.NeverAnswers,
}));

const { POST } = await import("../src/app/api/runtime/route");
const { REQUEST_SLICE } = await import("../src/lib/runtime/executor");

let db: TestDatabase;
let tenant: TestIdentity;
const budget = REQUEST_SLICE.budgetMs;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);

afterAll(async () => {
  REQUEST_SLICE.budgetMs = budget;
  await db?.close();
});

beforeEach(async () => {
  tenant = await db.seedTenant("request-budget");
  state.identity = tenant;
  state.user = {
    id: tenant.userId,
    email: "budget@example.test",
    name: "Budget",
  };
  state.calls = 0;
  state.aborted = 0;
});

describe("a run driven by the request that started it", () => {
  it("ends a call still in flight at the slice deadline and hands the run on", async () => {
    // Arrange
    // Above the 20 s a stage needs to be started at all (worker.ts).
    REQUEST_SLICE.budgetMs = 24_000;
    const startedAt = Date.now();

    // Act
    const response = await POST(
      new Request("https://osirus.test/api/runtime", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://osirus.test",
        },
        body: JSON.stringify({
          objective: "Erkläre in drei Sätzen, was ein Mutex ist.",
          requestId: crypto.randomUUID(),
        }),
      }),
    );
    await response.text();
    const elapsedMs = Date.now() - startedAt;

    // Assert
    const runId = response.headers.get("X-Osirus-Run-Id");
    const [run] = await db.raw<{ status: string }>(
      "select status from osirus.runs where id = $1::uuid",
      [runId],
    );
    const events = await db.raw<{ type: string; summary: string }>(
      "select type, summary from osirus.run_events where run_id = $1::uuid order by sequence",
      [runId],
    );
    // The model was asked, never answered, and the call was ended.
    expect(state.calls).toBeGreaterThan(0);
    expect(state.aborted).toBeGreaterThan(0);
    // Ended at the deadline, not when the platform would have ended it.
    expect(elapsedMs).toBeLessThan(REQUEST_SLICE.budgetMs + 15_000);
    // Not a failure and not a cancellation: the run goes on.
    expect(["running", "queued"]).toContain(run?.status);
    expect(events.map((event) => event.summary)).toContain(
      "Continuing in the background",
    );
    // Handed back at once, its work kept: the next slice claims the stage
    // now, not once a lease nobody renews has run out.
    const [open] = await db.raw<{ n: number }>(
      "select count(*)::int as n from osirus.run_attempts where run_id = $1::uuid and status in ('claimed', 'running')",
      [runId],
    );
    const [answer] = await db.raw<{
      status: string;
      due: boolean;
      refused: string | null;
    }>(
      "select status, coalesce(runnable_after <= now(), true) as due, output->>'blockedReason' as refused from osirus.run_stages where run_id = $1::uuid and name = 'Produce the answer'",
      [runId],
    );
    expect(open?.n).toBe(0);
    // A yield (blocked with no delay, settlement.ts), not a refusal parked
    // for later.
    expect(answer).toEqual({ status: "blocked", due: true, refused: null });
  }, 60_000);

  it("keeps the request's slice well below the route's limit", async () => {
    const { maxDuration } = await import("../src/app/api/runtime/route");

    expect(budget).toBeLessThanOrEqual(maxDuration * 1000 - 45_000);
  });
});
