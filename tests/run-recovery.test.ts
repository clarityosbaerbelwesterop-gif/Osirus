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

// The scheduler's recovery pass closes runs no request or poll will touch
// again (an automation, a closed tab). A run whose stage failed is one of
// them: nothing claims a failed stage, so only recovery can settle it.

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

const { closeFailedRuns, recoverStuckRuns, settleStaleCancellations } =
  await import("../src/lib/runtime/recovery");
const { claimNextStage } = await import("../src/lib/runtime/dispatch");
const { finalizeRun } = await import("../src/lib/runtime/worker");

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
  tenant = await db.seedTenant("recovery");
});

async function runStatus(runId: string) {
  const [row] = await db.raw<{ status: string; error_code: string | null }>(
    "select status, error_code from osirus.runs where id = $1",
    [runId],
  );
  return row;
}

async function makeStale(runId: string) {
  await db.raw("alter table osirus.runs disable trigger runs_touch_updated_at");
  await db.raw(
    "update osirus.runs set updated_at = now() - interval '1 hour' where id = $1",
    [runId],
  );
  await db.raw("alter table osirus.runs enable trigger runs_touch_updated_at");
}

describe("recoverStuckRuns", () => {
  it("fails a stale run whose stage the scheduler claim exhausted", async () => {
    const { runId, stageId } = await db.seedRun(tenant);
    await db.raw(
      `update osirus.run_stages
          set status = 'blocked', attempt_count = 1,
              runnable_after = now() - interval '1 second'
        where id = $1`,
      [stageId],
    );
    await db.raw(
      `insert into osirus.run_attempts
         (run_id, stage_id, attempt_number, worker_kind, status, started_at)
       values ($1, $2, 1, 'agent', 'failed', now() - interval '2 minutes')`,
      [runId, stageId],
    );
    // The scheduler claims across runs: the claim fails the exhausted stage
    // and returns nothing, so the tick never finalizes this run itself.
    expect(await claimNextStage({ workerId: "scheduler:test" })).toBeNull();
    await makeStale(runId);

    const recovered = await recoverStuckRuns(50);

    expect(recovered).toContainEqual({ runId, action: "finalized_failed" });
    expect(await runStatus(runId)).toMatchObject({
      status: "failed",
      error_code: "stage_failed",
    });
  });

  it("leaves a stale run alone while it still has unsettled work", async () => {
    const { runId, stageId } = await db.seedRun(tenant);
    await db.raw(
      "update osirus.run_stages set status = 'blocked' where id = $1",
      [stageId],
    );
    await makeStale(runId);

    const recovered = await recoverStuckRuns(50);

    expect(recovered.map((entry) => entry.runId)).not.toContain(runId);
    expect((await runStatus(runId))?.status).toBe("running");
  });
});

// A stage that reaches its limit in the scheduler's own claim ends without
// anybody hearing of it: the claim hands out nothing of that run. With the
// page closed the run then stood on "running" until the daily tick.
describe("closeFailedRuns", () => {
  it("closes a run whose stage failed, without waiting half an hour", async () => {
    // Arrange: the stage is at its slice limit, and only a tick claims it.
    const { runId, stageId } = await db.seedRun(tenant);
    await db.raw(
      `update osirus.run_stages
          set status = 'blocked', slice_count = 3,
              retry_policy = '{"maxAttempts": 1, "maxSlices": 3}'::jsonb
        where id = $1`,
      [stageId],
    );
    await claimNextStage({ workerId: "scheduler:test", runId });

    // Act
    const closed = await closeFailedRuns(50);

    // Assert
    expect(closed).toContain(runId);
    expect(await runStatus(runId)).toMatchObject({
      status: "failed",
      error_code: "stage_failed",
    });
  });

  it("leaves a run alone while another of its stages is at work", async () => {
    // Arrange
    const { runId, stageId } = await db.seedRun(tenant);
    await db.raw(
      "update osirus.run_stages set status = 'running' where id = $1",
      [stageId],
    );
    await db.raw(
      `insert into osirus.run_stages
         (run_id, ordinal, name, capability, status, worker_kind)
       select run_id, ordinal + 1, 'Broken', capability, 'failed', worker_kind
         from osirus.run_stages where id = $1`,
      [stageId],
    );

    // Act
    const closed = await closeFailedRuns(50);

    // Assert
    expect(closed).not.toContain(runId);
    expect((await runStatus(runId))?.status).toBe("running");
  });
});

describe("two workers that close a run at the same time", () => {
  it("both come back with how it ended", async () => {
    // Arrange
    const { runId, stageId } = await db.seedRun(tenant);
    await db.raw(
      "update osirus.run_stages set status = 'failed' where id = $1",
      [stageId],
    );
    const identity = {
      userId: tenant.userId,
      organizationId: tenant.organizationId,
      workspaceId: tenant.workspaceId,
    };

    // Act
    const [first, second] = await Promise.all([
      finalizeRun({ identity, runId }),
      finalizeRun({ identity, runId }),
    ]);

    // Assert
    expect([first.status, second.status]).toEqual(["failed", "failed"]);
    expect([first.reason, second.reason].sort()).toEqual([
      "already_settled",
      "stage_failed",
    ]);
  });
});

// Live 2026-12-01: a run sat in "cancelling" since 2026-11-19. Only a poll
// settled a cancel, and nobody polls a page that was closed.
describe("settleStaleCancellations", () => {
  async function cancelling(runId: string) {
    await db.raw(
      "update osirus.runs set status = 'cancelling', cancel_requested = true where id = $1",
      [runId],
    );
  }

  it("closes a stale cancel that no worker holds", async () => {
    const { runId, stageId } = await db.seedRun(tenant);
    await cancelling(runId);
    await makeStale(runId);

    expect(await settleStaleCancellations(50)).toContain(runId);
    expect((await runStatus(runId))?.status).toBe("cancelled");
    const [stage] = await db.raw<{ status: string }>(
      "select status from osirus.run_stages where id = $1",
      [stageId],
    );
    expect(stage?.status).toBe("cancelled");
  });

  it("waits while a worker still holds a live lease", async () => {
    const { runId, stageId } = await db.seedRun(tenant);
    await cancelling(runId);
    await db.raw(
      `insert into osirus.run_attempts
         (run_id, stage_id, attempt_number, worker_kind, status, started_at,
          lease_expires_at)
       values ($1, $2, 1, 'agent', 'running', now(), now() + interval '5 minutes')`,
      [runId, stageId],
    );
    await makeStale(runId);

    expect(await settleStaleCancellations(50)).not.toContain(runId);
    expect((await runStatus(runId))?.status).toBe("cancelling");
  });

  it("leaves a fresh cancel to the poll that is still watching", async () => {
    const { runId } = await db.seedRun(tenant);
    await cancelling(runId);

    expect(await settleStaleCancellations(50)).not.toContain(runId);
    expect((await runStatus(runId))?.status).toBe("cancelling");
  });
});
