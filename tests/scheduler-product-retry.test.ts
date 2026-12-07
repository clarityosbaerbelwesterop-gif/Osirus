import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase, type TestDatabase } from "./helpers/pglite";

// Live 2026-12-05: a Code run whose page was closed sat eleven hours. A stage
// parked for a provider's retry ended the scheduler's chain, and nothing else
// drove the run until the daily cron. The tick now waits for a person's
// parked stage; this is the query it asks.

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
}));

const { nextProductRetryInMs } = await import("@/lib/runtime/dispatch");

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);

afterAll(async () => {
  await db?.close();
});

async function parkedRun(input: { seconds: number; priority?: number }) {
  const tenant = await db.seedTenant(
    `retry-${Math.random().toString(36).slice(2, 8)}`,
  );
  const { runId, stageId } = await db.seedRun(tenant);
  await db.raw(`update osirus.runs set priority = $2 where id = $1`, [
    runId,
    input.priority ?? 0,
  ]);
  await db.raw(
    `update osirus.run_stages
        set status = 'blocked',
            runnable_after = now() + make_interval(secs => $2::int)
      where id = $1`,
    [stageId, input.seconds],
  );
  return runId;
}

describe("the next parked stage of a person's run", () => {
  it("is found when it is due, and Foundry trials do not count", async () => {
    // Arrange: a Foundry trial due sooner, a person's run due in a minute.
    await parkedRun({ seconds: 20, priority: -1 });
    const person = await parkedRun({ seconds: 60 });

    // Act
    const ms = await nextProductRetryInMs();

    // Assert: the person's run, about 60 s away.
    expect(ms).not.toBeNull();
    expect(ms!).toBeGreaterThan(50_000);
    expect(ms!).toBeLessThanOrEqual(60_000);

    // A paused or stopped run is not waited for.
    await db.raw(`update osirus.runs set paused_at = now() where id = $1`, [
      person,
    ]);
    expect(await nextProductRetryInMs()).toBeNull();
  });
});
