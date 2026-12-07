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

// Caught before release (2026-12-06): the start route coerced every coding
// permission but "accept-edits" to "ask", so a task started "Autonom" was
// stored, and run, as "ask". The real route against the real schema; only
// the identity provider is mocked (as in mode-selection.test.ts).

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
  tenant = await db.seedTenant("autonomous-start");
  state.identity = tenant;
  state.user = {
    id: tenant.userId,
    email: "autonomous@example.test",
    name: "Autonomous",
  };
});

async function start(permission: string) {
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
        coding: { repository: "osirus:demo", branch: "main", permission },
      }),
    }),
  );
  await response.text();
  const runId = response.headers.get("X-Osirus-Run-Id");
  const [row] = await db.raw<{ input: Record<string, unknown> | string }>(
    "select input from osirus.runs where id = $1::uuid",
    [runId],
  );
  const input =
    typeof row?.input === "string" ? JSON.parse(row.input) : row?.input;
  return input as { coding?: { permission?: string } };
}

describe("starting a coding run", () => {
  it("stores the permission it was started with, autonomous included", async () => {
    // Act
    const autonomous = await start("autonomous");
    const edits = await start("accept-edits");
    const ask = await start("ask");

    // Assert
    expect(autonomous.coding?.permission).toBe("autonomous");
    expect(edits.coding?.permission).toBe("accept-edits");
    expect(ask.coding?.permission).toBe("ask");
  });
});
