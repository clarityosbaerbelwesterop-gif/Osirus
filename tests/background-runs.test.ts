import { describe, expect, it } from "vitest";
import {
  chainDecision,
  needsBackground,
  TICK_SLICE,
} from "../src/lib/runtime/background";
import { CODING_RUN_BUDGET } from "../src/lib/runtime/run-budget";

// A closed tab used to park a person's run until the next hourly tick.

describe("background continuation", () => {
  it("continues only runs with claimable work", () => {
    for (const status of ["queued", "running", "verifying", "repairing"])
      expect(needsBackground(status)).toBe(true);
    for (const status of [
      "waiting_for_approval",
      "completed",
      "failed",
      "cancelled",
      null,
    ])
      expect(needsBackground(status)).toBe(false);
  });

  it("chains a tick while a person's run moved, without charging research", () => {
    expect(
      chainDecision({
        chain: 0,
        maxChain: 288,
        productMoved: 2,
        foundry: false,
        pulse: false,
        rsi: false,
      }),
    ).toEqual({ chained: true, charge: false });
    expect(
      chainDecision({
        chain: 3,
        maxChain: 288,
        productMoved: 0,
        foundry: false,
        pulse: false,
        rsi: false,
      }),
    ).toEqual({ chained: false, charge: false });
    expect(
      chainDecision({
        chain: 3,
        maxChain: 288,
        productMoved: 1,
        foundry: true,
        pulse: false,
        rsi: false,
      }),
    ).toEqual({ chained: true, charge: true });
  });

  it("keeps a person's run chained as long as it may work, and stops every chain at the hard cap", () => {
    // Live 2026-12-07: a product chain stopped after 60 ticks, about four
    // hours, while a Code task on "ultra" may work eight (run-budget.ts); the
    // rest waited for the next hourly tick. Its own ceilings end a run.
    const eightHours = Math.ceil(
      CODING_RUN_BUDGET.ultra.maxWallClockMs / TICK_SLICE.budgetMs,
    );
    expect(
      chainDecision({
        chain: eightHours,
        maxChain: 288,
        productMoved: 1,
        foundry: false,
        pulse: false,
        rsi: false,
      }).chained,
    ).toBe(true);
    expect(
      chainDecision({
        chain: 288,
        maxChain: 288,
        productMoved: 5,
        foundry: true,
        pulse: true,
        rsi: true,
      }).chained,
    ).toBe(false);
  });
});

describe("which runs keep the chain going", () => {
  it("counts a person's run, with or without a stored baseline policy", async () => {
    const { isProductStage } = await import("../src/lib/runtime/background");
    expect(isProductStage(undefined)).toBe(true);
    expect(isProductStage({})).toBe(true);
    expect(isProductStage({ policy: { label: "baseline", genome: {} } })).toBe(
      true,
    );
  });

  it("does not count a Foundry trial with its own model", async () => {
    const { isProductStage } = await import("../src/lib/runtime/background");
    expect(
      isProductStage({
        policy: { label: "trial", genome: {}, model: "openrouter:a/b" },
      }),
    ).toBe(false);
  });
});
