import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { ArmStageContext, StageOutcome } from "../src/lib/arms/types";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

// Osirus Code works on one task for hours, in slices of four minutes. What a
// slice needs from the one before it, how often a stage may hand back or lose
// its worker, and how the time it worked is counted decide whether a long
// task ends finished or silently dead. Production, November and December
// 2026: three of four failed Code runs died of lost leases, the answer stage
// was allowed eight slices (32 minutes) against budgets of up to eight hours,
// and none of 39 stored budgets had ever counted a second.
//
// The real worker, claim function and schema; only the stage's own work is
// scripted.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  stage: null as null | ((context: ArmStageContext) => Promise<StageOutcome>),
}));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/arms/registry", () => ({
  armFor: () => ({
    executeStage: (context: ArmStageContext) => holder.stage!(context),
  }),
}));

const { CodingArm } = await import("../src/lib/arms/coding");
const { appendStages, claimNextStage, finishAttempt, persistGraph, setBudget } =
  await import("../src/lib/runtime/dispatch");
const { driveSlices, finalizeRun } = await import("../src/lib/runtime/worker");
const { RuntimeRepository } = await import("../src/lib/runtime/repository");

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
  tenant = await db.seedTenant("long-runs");
  holder.stage = null;
});

const identity = () => ({
  userId: tenant.userId,
  organizationId: tenant.organizationId,
  workspaceId: tenant.workspaceId,
});

/** One slice of a run, driven the way a poll or a tick drives it. */
const slice = (runId: string, maxStages = 1) =>
  driveSlices({
    runId,
    workerId: "test:slice",
    deadlineAt: Date.now() + 240_000,
    signal: new AbortController().signal,
    identity: identity(),
    maxStages,
  });

/** A Code run whose work in the repository is about to start. */
async function codeRunAtWork() {
  const { runId, stageId } = await db.seedRun(tenant);
  await db.raw("delete from osirus.run_stages where id = $1", [stageId]);
  const stages = await persistGraph({
    runId,
    graph: new CodingArm().buildWorkflow(),
  });
  const work = stages.get("answer")!;
  await db.raw(
    `update osirus.run_stages set status = 'completed', completed_at = now()
      where run_id = $1
        and ordinal < (select ordinal from osirus.run_stages where id = $2)
         or id = $3`,
    [runId, work, stages.get("open-workspace")],
  );
  return { runId, work, stages };
}

const stageRow = async (stageId: string) =>
  (
    await db.raw<{ status: string; slice_count: number }>(
      "select status, slice_count from osirus.run_stages where id = $1",
      [stageId],
    )
  )[0]!;

const loseLease = (attemptId: string) =>
  db.raw(
    "update osirus.run_attempts set lease_expires_at = now() - interval '1 second' where id = $1",
    [attemptId],
  );

describe("from one slice to the next", () => {
  it("keeps the engine's session, so the work goes on instead of starting over", async () => {
    // Arrange: the first slice opens a session and hands back mid-work.
    const { runId } = await db.seedRun(tenant);
    await db.raw(
      "update osirus.run_stages set status = 'pending' where run_id = $1",
      [runId],
    );
    const seen: unknown[] = [];
    holder.stage = async (context) => {
      seen.push(context.state.engine ?? null);
      context.state.engine = { v: 1, password: "pw-1", sessionId: "ses-1" };
      context.state.engineDeliveryAsked = true;
      return { kind: "PROGRESS", output: {}, resume: {} };
    };

    // Act
    await slice(runId);
    await slice(runId);

    // Assert
    expect(seen).toEqual([
      null,
      { v: 1, password: "pw-1", sessionId: "ses-1" },
    ]);
  });

  it("remembers that a run left the engine, so it never switches back", async () => {
    const { runId } = await db.seedRun(tenant);
    await db.raw(
      "update osirus.run_stages set status = 'pending' where run_id = $1",
      [runId],
    );
    const seen: unknown[] = [];
    holder.stage = async (context) => {
      seen.push(context.state.engineOff ?? null);
      context.state.engineOff = "engine_idle";
      return { kind: "PROGRESS", output: {}, resume: {} };
    };

    await slice(runId);
    await slice(runId);

    expect(seen).toEqual([null, "engine_idle"]);
  });
});

describe("what the browser gets of a run", () => {
  it("never holds a checkpoint's inner state, the engine's password least of all", async () => {
    // Arrange
    const { runId } = await db.seedRun(tenant);
    await db.raw(
      "update osirus.run_stages set status = 'pending' where run_id = $1",
      [runId],
    );
    holder.stage = async (context) => {
      context.state.engine = { v: 1, password: "pw-secret-7", root: "/repo" };
      context.state.loopState = { observations: ["observation-9"] };
      return { kind: "PROGRESS", output: {}, resume: {} };
    };
    await slice(runId);

    // Act
    const snapshot = await new RuntimeRepository(tenant.userId).getSnapshot(
      runId,
    );

    // Assert: it was stored, and it stays on the server.
    const [stored] = await db.raw<{ state: { engine?: unknown } }>(
      "select state from osirus.checkpoints where run_id = $1",
      [runId],
    );
    expect(stored!.state.engine).toMatchObject({ password: "pw-secret-7" });
    const sent = JSON.stringify(snapshot);
    expect(sent).not.toContain("pw-secret-7");
    expect(sent).not.toContain("observation-9");
  });

  it("leaves out what only the server reads, however long the run is", async () => {
    // Arrange: five slices, each with its internal records.
    const { runId } = await db.seedRun(tenant);
    await db.raw(
      "update osirus.run_stages set status = 'pending' where run_id = $1",
      [runId],
    );
    holder.stage = async (context) => {
      await context.runtime.activity("agent.step", "Step for the person");
      return { kind: "PROGRESS", output: {}, resume: {} };
    };
    for (let index = 0; index < 5; index += 1) await slice(runId);

    // Act
    const snapshot = await new RuntimeRepository(tenant.userId).getSnapshot(
      runId,
    );

    // Assert: every step a person reads, no internal event, three attempts.
    expect(snapshot.events.map((event) => event.type)).toEqual(
      Array(5).fill("agent.step"),
    );
    expect(
      snapshot.attempts.map((attempt) => Number(attempt.attempt_number)),
    ).toEqual([3, 4, 5]);
  });
});

describe("the work in the repository", () => {
  it("may hand back as often as a long task needs", async () => {
    // Arrange
    const { runId, work } = await codeRunAtWork();

    // Act: forty slices of four minutes are 160 minutes of work.
    let claimed = 0;
    for (let index = 0; index < 40; index += 1) {
      const next = await claimNextStage({ workerId: "tick:test", runId });
      if (!next) break;
      expect(next.stageId).toBe(work);
      claimed += 1;
      await finishAttempt({
        attemptId: next.attemptId,
        leaseToken: next.leaseToken,
        attemptStatus: "completed",
        stageStatus: "blocked",
      });
    }

    // Assert
    expect(claimed).toBe(40);
    expect((await stageRow(work)).status).toBe("blocked");
  });

  it("survives workers that vanish, as on 2 December 2026", async () => {
    // Arrange: a worker takes the stage and dies; its lease runs out.
    const { runId, work } = await codeRunAtWork();
    for (let index = 0; index < 3; index += 1) {
      const lost = await claimNextStage({ workerId: `tick:${index}`, runId });
      await loseLease(lost!.attemptId);
    }

    // Act
    const next = await claimNextStage({ workerId: "tick:next", runId });

    // Assert
    expect(next?.stageId).toBe(work);
    expect((await stageRow(work)).status).toBe("running");
  });

  it("still ends when every worker vanishes", async () => {
    const { runId, work } = await codeRunAtWork();

    let claims = 0;
    for (let index = 0; index < 30; index += 1) {
      const lost = await claimNextStage({ workerId: `tick:${index}`, runId });
      if (!lost) break;
      claims += 1;
      await loseLease(lost.attemptId);
    }

    expect(claims).toBeLessThan(10);
    expect((await stageRow(work)).status).toBe("failed");
  });

  it("keeps the limit on its own failures, however many workers vanished", async () => {
    // Arrange: two lost workers, then the stage itself fails once.
    const { runId, work } = await codeRunAtWork();
    for (let index = 0; index < 2; index += 1) {
      const lost = await claimNextStage({ workerId: `tick:${index}`, runId });
      await loseLease(lost!.attemptId);
    }
    let failures = 0;
    holder.stage = async () => {
      failures += 1;
      return {
        kind: "FAILED",
        failureClass: "agent_loop_failed",
        error: "no answer",
        retryable: true,
      };
    };

    // Act: a failure is retried once (each try can cost model calls).
    for (let index = 0; index < 5; index += 1) {
      await slice(runId);
      await db.raw(
        "update osirus.run_stages set runnable_after = null where id = $1",
        [work],
      );
    }

    // Assert
    expect(failures).toBe(2);
    expect((await stageRow(work)).status).toBe("failed");
  });
});

describe("a stage that only adds to a finished answer", () => {
  /** A Code run whose answer is there and whose checks are next. */
  async function codeRunAtChecks() {
    const run = await codeRunAtWork();
    await db.raw(
      `update osirus.run_stages set status = 'completed', completed_at = now()
        where id = $1`,
      [run.work],
    );
    return { ...run, checks: run.stages.get("run-checks")! };
  }

  it("is left out when it fails for good, and the run ends with its answer", async () => {
    // Arrange: the checks break; everything after them works.
    const { runId, checks, stages } = await codeRunAtChecks();
    const ran: string[] = [];
    holder.stage = async (context) => {
      const kind = String(context.work.stageInput.stageKind);
      ran.push(kind);
      return kind === "run_checks"
        ? {
            kind: "FAILED",
            failureClass: "sandbox_unavailable",
            error: "the workspace is gone",
            retryable: false,
          }
        : { kind: "COMPLETE", output: {} };
    };

    // Act
    const driven = await slice(runId, 10);
    const completion = await finalizeRun({ identity: identity(), runId });

    // Assert
    expect(ran).toEqual(["run_checks", "finalize_workspace", "verify"]);
    expect(driven.failed).toBe(1);
    expect((await stageRow(checks)).status).toBe("skipped");
    expect((await stageRow(stages.get("verify")!)).status).toBe("completed");
    expect(completion.status).toBe("completed");
  });

  it("is left out at its slice limit, and the same claim takes the next stage", async () => {
    // Arrange: the checks handed back as often as they may.
    const { runId, checks, stages } = await codeRunAtChecks();
    await db.raw(
      `update osirus.run_stages
          set status = 'blocked', attempt_count = 1,
              slice_count = (retry_policy->>'maxSlices')::int
        where id = $1`,
      [checks],
    );

    // Act
    const next = await claimNextStage({ workerId: "tick:test", runId });

    // Assert
    expect((await stageRow(checks)).status).toBe("skipped");
    expect(next?.stageId).toBe(stages.get("finalize-workspace"));
  });
});

describe("a stage added while the run works", () => {
  it("keeps what its failure means for the run", async () => {
    // Arrange
    const { runId, work } = await codeRunAtWork();
    const added = (key: string, failurePolicy?: string) => ({
      key,
      name: key,
      capability: "coding",
      input: { stageKind: "answer" },
      dependsOn: [],
      failurePolicy,
    });

    // Act
    await appendStages({
      runId,
      afterStageId: work,
      nodes: [added("more-work"), added("more-checks", "skip_stage")],
      tailKey: "more-checks",
    });

    // Assert
    const rows = await db.raw<{ name: string; failure_policy: string }>(
      `select name, failure_policy from osirus.run_stages
        where run_id = $1 and name like 'more-%' order by name desc`,
      [runId],
    );
    expect(rows).toEqual([
      { name: "more-work", failure_policy: "fail_run" },
      { name: "more-checks", failure_policy: "skip_stage" },
    ]);
  });
});

describe("a retry", () => {
  it("is known to be the last one by the worker that makes it", async () => {
    // Arrange: a stage that may fail once and is tried again.
    const { runId, work } = await codeRunAtWork();
    const failing = {
      attemptStatus: "failed" as const,
      stageStatus: "blocked" as const,
      failureClass: "agent_loop_failed",
    };

    // Act
    const first = await claimNextStage({ workerId: "tick:1", runId });
    await finishAttempt({ ...first!, ...failing });
    const second = await claimNextStage({ workerId: "tick:2", runId });

    // Assert: each worker sees the count with its own try in it.
    expect(second?.stageId).toBe(work);
    expect([first?.attemptCount, second?.attemptCount]).toEqual([1, 2]);
    expect(second?.maxAttempts).toBe(2);
  });
});

describe("the time a run worked", () => {
  it("counts against its time budget and ends the run when it is spent", async () => {
    // Arrange: a run allowed an hour, whose slices take a few milliseconds.
    const { runId } = await db.seedRun(tenant);
    await db.raw(
      "update osirus.run_stages set status = 'pending' where run_id = $1",
      [runId],
    );
    await setBudget({ runId, scope: "run", maxWallClockMs: 3_600_000 });
    holder.stage = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { kind: "PROGRESS", output: {}, resume: {} };
    };
    const used = async () => {
      const [budget] = await db.raw<{ used: string }>(
        "select consumed_wall_clock_ms::text as used from osirus.run_budgets where run_id = $1",
        [runId],
      );
      return Number(budget!.used);
    };

    // Act: one slice, then one more with a millisecond of the hour left.
    const first = await slice(runId);
    const afterFirst = await used();
    await db.raw(
      "update osirus.run_budgets set consumed_wall_clock_ms = 3599999 where run_id = $1",
      [runId],
    );
    const last = await slice(runId);

    // Assert
    expect(afterFirst).toBeGreaterThanOrEqual(4);
    expect(first.exhausted ?? null).toBeNull();
    expect(await used()).toBeGreaterThan(3_600_000);
    expect(last.exhausted).toBe("wall_clock");
  });
});
