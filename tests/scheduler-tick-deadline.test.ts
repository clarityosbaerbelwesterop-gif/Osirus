import { afterEach, describe, expect, it, vi } from "vitest";

// Live 2026-12-07: once a person closes the page, a chain of scheduler ticks
// drives their Code run. The starting request ends a call still in flight at
// its 240 s deadline (#210); a chained tick ended none. A long test run or a
// slow model call ran on until the platform ended the function at 300 s:
// nothing was checkpointed, the stage waited for its lease to run out, and
// the next tick -- asked for only once a tick ends -- was never asked for.
// The run then sat until the hourly tick.

const seen = vi.hoisted(() => ({
  probes: [] as Array<Record<string, unknown>>,
  signals: [] as AbortSignal[],
  abortedAt: null as number | null,
  later: [] as Array<() => Promise<void>>,
  triggered: [] as number[],
  /** What the tick did, in order. */
  steps: [] as string[],
  /** When a person's next parked stage is due. */
  retryIn: null as number | null,
  /** How long the phases before the claim loop take. */
  setupMs: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({
  after: (task: () => Promise<void>) => {
    seen.later.push(task);
  },
}));
vi.mock("@/lib/env", () => ({
  env: { OSIRUS_SCHEDULER_SECRET: "tick-secret" },
}));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceRateLimit: async () => undefined,
  RateLimitError: class extends Error {},
  RateLimitUnavailableError: class extends Error {},
}));
vi.mock("@/lib/runtime/dispatch", () => ({
  claimNextStage: async () => {
    seen.steps.push("claim");
    return seen.probes.shift() ?? null;
  },
  nextProductRetryInMs: async () => seen.retryIn,
}));
vi.mock("@/lib/runtime/worker", () => ({
  // A stage whose call outlasts any slice: it ends only when it is ended.
  executeClaimedStage: async ({ signal }: { signal: AbortSignal }) => {
    seen.signals.push(signal);
    await new Promise<void>((resolve) => {
      const giveUp = setTimeout(resolve, 3_000);
      signal.addEventListener(
        "abort",
        () => {
          seen.abortedAt = Date.now();
          clearTimeout(giveUp);
          resolve();
        },
        { once: true },
      );
    });
    return {
      settled: true,
      outcome: { kind: "PROGRESS", output: {}, resume: {} },
      budget: null,
    };
  },
  driveSlices: async () => ({
    claimed: 0,
    completed: 0,
    failed: 0,
    yielded: true,
    idle: false,
    exhausted: null,
  }),
  finalizeRun: async () => undefined,
}));
vi.mock("@/lib/automations/store", () => ({
  startDueAutomations: async () => {
    await new Promise((resolve) => setTimeout(resolve, seen.setupMs));
    return [];
  },
}));
vi.mock("@/lib/runtime/recovery", () => ({
  recoverStuckRuns: async () => [],
  closeAbandonedWaits: async () => [],
  closeFailedRuns: async () => {
    seen.steps.push("close failed runs");
    return ["run-9"];
  },
  settleStaleCancellations: async () => [],
}));
vi.mock("@/lib/cloud-agents/settle", () => ({
  settleEndedCloudAgents: async () => {
    seen.steps.push("tell the ends of cloud agents");
    return 0;
  },
}));
vi.mock("@/lib/privacy/retention", () => ({
  applyRetention: async () => ({}),
}));
vi.mock("@/lib/connectors/reseal", () => ({
  resealLegacySecrets: async () => ({}),
}));
vi.mock("@/lib/billing/economics", () => ({
  checkProviderCredit: async () => null,
}));
vi.mock("@/lib/intelligence/production/runner", () => ({
  runFoundryTick: async () => null,
  chargeChainedTick: async () => undefined,
}));
vi.mock("@/lib/agent/pulse/scheduler", () => ({
  runCapabilityPulseTick: async () => null,
}));
vi.mock("@/lib/intelligence/rsi/scheduler", () => ({
  runRsiTick: async () => null,
}));
vi.mock("@/lib/intelligence/production/operator", () => ({
  triggerTick: async (chain: number) => {
    seen.triggered.push(chain);
  },
}));

const { TICK_SLICE } = await import("@/lib/runtime/background");
const { POST } = await import("@/app/api/scheduler/tick/route");
const { sliceDeadlineAbort } = await import("@/lib/arms/base");
// The tick loads these on its first call. Loading them here keeps that out of
// the time these tests measure.
await import("@/lib/coding/release");
await import("@/lib/sandbox");

const budgetMs = TICK_SLICE.budgetMs;
afterEach(() => {
  TICK_SLICE.budgetMs = budgetMs;
  seen.probes.length = 0;
  seen.signals.length = 0;
  seen.later.length = 0;
  seen.triggered.length = 0;
  seen.steps.length = 0;
  seen.abortedAt = null;
  seen.setupMs = 0;
  seen.retryIn = null;
});

function chainedTick(chain: number) {
  return new Request("https://osirus.test/api/scheduler/tick", {
    method: "POST",
    headers: {
      "x-osirus-scheduler-secret": "tick-secret",
      "x-osirus-chain": String(chain),
    },
  });
}

describe("a chained scheduler tick", () => {
  it("ends a call still in flight at its deadline and asks for the next tick", async () => {
    // Arrange: a person's run, and phases before the claim loop that take
    // a good part of the tick's budget -- the platform counts them too. The
    // rest is room for a busy machine.
    TICK_SLICE.budgetMs = 1_500;
    seen.setupMs = 600;
    seen.probes.push({
      runId: "run-1",
      stageId: "stage-1",
      requestedBy: "user-1",
      organizationId: "org-1",
      workspaceId: "ws-1",
      stageInput: { armId: "coding" },
    });

    // Act
    const startedAt = Date.now();
    const response = await POST(chainedTick(5));
    for (const task of seen.later.splice(0)) await task();

    // Assert: the call was ended at the deadline, counted from the tick's
    // start, with a reason the arms read as "this slice's time is up" (they
    // keep the work for the next slice instead of failing it).
    expect(response.status).toBe(200);
    expect(seen.signals).toHaveLength(1);
    const signal = seen.signals[0]!;
    expect(signal.aborted).toBe(true);
    expect(sliceDeadlineAbort(signal)).toBe(true);
    const endedAfterMs = seen.abortedAt! - startedAt;
    expect(endedAfterMs).toBeGreaterThanOrEqual(1_450);
    expect(endedAfterMs).toBeLessThan(2_000);
    // The run moved, so the chain goes on.
    expect(seen.triggered).toEqual([6]);
  });

  it("keeps the chain for a run that waits hours for its quota", async () => {
    // Arrange: a tick that has a second left for waiting. Its page is closed:
    // without the next tick the run would sit until the daily cron.
    TICK_SLICE.budgetMs = 21_500;
    seen.retryIn = 4 * 60 * 60 * 1000;

    // Act
    await POST(chainedTick(5));
    for (const task of seen.later.splice(0)) await task();

    // Assert
    expect(seen.triggered).toEqual([6]);
  });

  it("lets go of a run that waits for next week's quota", async () => {
    TICK_SLICE.budgetMs = 21_500;
    seen.retryIn = 6 * 60 * 60 * 1000;

    await POST(chainedTick(5));

    expect(seen.later).toEqual([]);
  });

  it("closes the runs whose stage its own claim ended", async () => {
    // Arrange: the claim ends a stage at its limit and hands out nothing.

    // Act
    const response = await POST(chainedTick(5));

    // Assert: after the claims, or the run would wait for the next tick. And
    // a cloud agent's person hears of a run closed here in the same tick.
    expect(seen.steps).toEqual([
      "claim",
      "close failed runs",
      "tell the ends of cloud agents",
    ]);
    expect(await response.json()).toMatchObject({ failedClosed: 1 });
  });
});
