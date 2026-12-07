import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

// What a call costs the person's quota (gateway/usage.ts). PR #198 made a
// failed call free (production 2026-12-04: a refused call ate the quota).
// Review 2026-12-06: it made a stopped answer free too, although the person
// had read it and the provider billed it.

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
}));

const { recordGatewayCall } = await import("@/lib/gateway/usage");
type Model = Parameters<typeof recordGatewayCall>[0]["model"];

const model = {
  provider: "openrouter",
  ref: "openrouter:anthropic/claude-sonnet-5.5",
  id: "anthropic/claude-sonnet-5.5",
  name: "Claude Sonnet 5.5",
  free: false,
  inputPerMillionUsd: 3,
  outputPerMillionUsd: 15,
} as unknown as Model;

let db: TestDatabase;
let tenant: TestIdentity;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
  tenant = await db.seedTenant("usage-charge");
}, 120_000);

afterAll(async () => {
  await db?.close();
});

async function costOf(
  status: "completed" | "failed" | "cancelled",
  usage: { inputTokens?: number; outputTokens?: number },
) {
  const surface = `charge-${status}-${usage.outputTokens ?? 0}`;
  await recordGatewayCall({
    identity: tenant,
    model,
    surface,
    sessionId: null,
    status,
    usage,
    latencyMs: 1000,
  });
  const [row] = await db.raw<{ cost: string }>(
    `select estimated_cost_usd::text as cost from osirus.model_calls
      where request_metadata->>'surface' = $1`,
    [surface],
  );
  return Number(row?.cost);
}

describe("what a call costs the person's quota", () => {
  it("charges what was produced, whatever ended the call", async () => {
    // Act
    const completed = await costOf("completed", {
      inputTokens: 1000,
      outputTokens: 1000,
    });
    const stoppedAfterText = await costOf("cancelled", {
      inputTokens: 1000,
      outputTokens: 1000,
    });
    const brokeMidAnswer = await costOf("failed", {
      inputTokens: 1000,
      outputTokens: 400,
    });
    const refused = await costOf("failed", {
      inputTokens: 50_000,
      outputTokens: 0,
    });

    // Assert: 1k in at 3 $/M + 1k out at 15 $/M = 0.018 $.
    expect(completed).toBeCloseTo(0.018, 6);
    expect(stoppedAfterText).toBeCloseTo(0.018, 6);
    expect(brokeMidAnswer).toBeCloseTo(0.009, 6);
    // Nothing produced: free, as PR #198 intended.
    expect(refused).toBe(0);
  });
});
