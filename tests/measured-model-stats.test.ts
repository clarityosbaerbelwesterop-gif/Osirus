import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

// Live 2026-12-07: production measured Code's automatic model at 12 ms per
// agent decision while it took 31-184 s. The model cache answers a
// decision it has seen before without asking a model -- no tokens, about
// 12 ms -- and that answer was recorded like a model call. Six such
// replays next to a handful of real minute-long decisions made the median
// 12 ms, so the slow model kept leading every pick. A call that consumed no
// tokens never reached a model and says nothing about its speed.

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));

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

const { measuredModelStats } =
  await import("../src/lib/gateway/measured-store");
const { measuredPenalty } = await import("../src/lib/gateway/measured");

const MODEL = "nvidia:nvidia/nemotron-3-ultra-550b-a55b";

let db: TestDatabase;
let tenant: TestIdentity;
beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
  tenant = await db.seedTenant("measured");
}, 120_000);
afterAll(async () => {
  await db?.close();
});

async function decision(
  run: { runId: string; stageId: string },
  call: {
    index: number;
    status: "completed" | "failed";
    latencyMs: number;
    tokens: [number, number] | null;
  },
) {
  await db.raw(
    `insert into osirus.model_calls
       (organization_id, workspace_id, run_id, stage_id, provider, model,
        logical_role, status, request_metadata, input_tokens, output_tokens,
        latency_ms, completed_at)
     values ($1, $2, $3, $4, 'gateway', $5, 'CODING', $6,
             jsonb_build_object('armId', 'coding', 'loopCall', $7::int),
             $8, $9, $10, now())`,
    [
      tenant.organizationId,
      tenant.workspaceId,
      run.runId,
      run.stageId,
      MODEL,
      call.status,
      call.index,
      call.tokens?.[0] ?? null,
      call.tokens?.[1] ?? null,
      call.latencyMs,
    ],
  );
}

describe("the measured speed of a model", () => {
  it("counts only the decisions a model answered, not replays from the cache", async () => {
    // Arrange: the live pattern -- four real decisions of a minute or more
    // (one failed), six replays of decisions the cache had seen.
    const run = await db.seedRun(tenant);
    const real = [
      {
        latencyMs: 61_000,
        status: "completed" as const,
        tokens: [3302, 195] as [number, number],
      },
      {
        latencyMs: 73_000,
        status: "completed" as const,
        tokens: [3336, 775] as [number, number],
      },
      { latencyMs: 39_550, status: "failed" as const, tokens: null },
      {
        latencyMs: 84_000,
        status: "completed" as const,
        tokens: [3410, 402] as [number, number],
      },
    ];
    let index = 0;
    for (const call of real) await decision(run, { index: ++index, ...call });
    for (let replay = 0; replay < 6; replay += 1)
      await decision(run, {
        index: ++index,
        status: "completed",
        latencyMs: 12,
        tokens: [0, 0],
      });

    // Act
    const stats = await measuredModelStats();

    // Assert
    const stat = stats.get(MODEL);
    expect(stat).toEqual({ calls: 4, failed: 1, p50Ms: 67_000 });
    expect(measuredPenalty(stat)).toBeGreaterThanOrEqual(20);
  });
});
