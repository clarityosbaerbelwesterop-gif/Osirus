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
import type { GatewayModel } from "../src/lib/gateway/models";

// Production journey 2026-12-04: the free plan listed Claude Haiku 5.5, the
// run was started with that public id, the pin came back "unavailable", and
// the stage failed in 11s because nothing had chosen a listed model.
// A missing pin on Agents must take an allowed listed model.

const haiku: GatewayModel = {
  ref: "nvidia:claude-haiku-5.5",
  provider: "nvidia",
  providerLabel: "NVIDIA",
  id: "claude-haiku-5.5",
  name: "Claude Haiku 5.5",
  vendor: "Anthropic",
  free: true,
  reasoning: false,
  contextLength: 128_000,
  inputPerMillionUsd: 0,
  outputPerMillionUsd: 0,
  rank: 40,
};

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

vi.mock("@/lib/gateway/models", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/lib/gateway/models")>();
  return {
    ...actual,
    resolveModelSelection: async (value: string) =>
      value === "m_knownhaiku000000" ? haiku : null,
    listGatewayModels: async () => ({ models: [haiku], providers: [] }),
  };
});

const { POST } = await import("../src/app/api/runtime/route");

let db: TestDatabase;
let tenant: TestIdentity;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  tenant = await db.seedTenant(
    `free-pin-${Math.random().toString(36).slice(2, 8)}`,
  );
  state.identity = tenant;
  state.user = {
    id: tenant.userId,
    email: "free-pin@example.test",
    name: "Free Pin",
  };
});

function post(modelId?: string) {
  return POST(
    new Request("https://osirus.test/api/runtime", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://osirus.test",
      },
      body: JSON.stringify({
        objective: "Antworte nur mit dem Wort OK.",
        requestId: crypto.randomUUID(),
        surface: "ai",
        ...(modelId ? { modelId } : {}),
      }),
    }),
  );
}

async function pinned(response: Response) {
  const runId = response.headers.get("X-Osirus-Run-Id");
  expect(response.status).toBe(200);
  expect(runId).toBeTruthy();
  await response.text();
  const [row] = await db.raw<{ pinned: string | null }>(
    "select input->>'pinnedModel' as pinned from osirus.runs where id = $1::uuid",
    [runId],
  );
  return { row, fallback: response.headers.get("X-Osirus-Model-Fallback") };
}

describe("a free-plan model id that the list no longer has", () => {
  it("pins an allowed listed model instead of leaving the run unpinned", async () => {
    const { row, fallback } = await pinned(await post("m_not_in_this_list"));
    expect(fallback).toBe("unavailable");
    expect(row?.pinned).toBe("nvidia:claude-haiku-5.5");
  });

  it("pins the model the public id names when that id still resolves", async () => {
    const { row, fallback } = await pinned(await post("m_knownhaiku000000"));
    expect(fallback).toBeNull();
    expect(row?.pinned).toBe("nvidia:claude-haiku-5.5");
  });

  it("does not pin a gateway model when the caller named none", async () => {
    const { row, fallback } = await pinned(await post());
    expect(fallback).toBeNull();
    expect(row?.pinned ?? null).toBeNull();
  });
});
