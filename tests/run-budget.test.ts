import { describe, expect, it } from "vitest";
import {
  callsWithin,
  CODING_RUN_BUDGET,
  DEFAULT_RUN_BUDGET,
  runBudgetFor,
  workCalls,
  workTimeMs,
  workUntil,
} from "../src/lib/runtime/run-budget";

// Owner's request 2026-12-06: Code must be able to work through a task on its
// own. 40 model calls in 30 minutes ended long Code tasks early.

describe("the ceilings a run gets", () => {
  it("keeps the default for runs that are not coding tasks", () => {
    expect(runBudgetFor({ surface: "ai" })).toEqual(DEFAULT_RUN_BUDGET);
    expect(runBudgetFor(null)).toEqual(DEFAULT_RUN_BUDGET);
    expect(runBudgetFor("not json")).toEqual(DEFAULT_RUN_BUDGET);
  });

  it("grows with a coding task's effort", () => {
    const calls = (effort: string) =>
      runBudgetFor({ surface: "coding", coding: { effort } }).maxModelCalls;
    expect(calls("leicht")).toBe(40);
    expect(calls("mittel")).toBe(80);
    expect(calls("hoch")).toBe(160);
    expect(calls("super")).toBe(300);
    expect(calls("ultra")).toBe(500);
    // An unknown effort is treated as the default effort, "mittel".
    expect(calls("riesig")).toBe(80);
  });

  it("gives an autonomous coding run at least the 'hoch' ceilings", () => {
    expect(
      runBudgetFor(
        JSON.stringify({
          surface: "coding",
          coding: { effort: "leicht", permission: "autonomous" },
        }),
      ),
    ).toEqual(CODING_RUN_BUDGET.hoch);
    expect(
      runBudgetFor({
        surface: "coding",
        coding: { effort: "ultra", permission: "autonomous" },
      }),
    ).toEqual(CODING_RUN_BUDGET.ultra);
  });
});

const MINUTE = 60_000;

describe("the time a run may work", () => {
  it("is half an hour to eight hours for a coding task, by its effort", () => {
    const minutes = Object.fromEntries(
      Object.entries(CODING_RUN_BUDGET).map(([effort, budget]) => [
        effort,
        workTimeMs(budget.maxWallClockMs) / MINUTE,
      ]),
    );

    expect(minutes).toEqual({
      leicht: 30,
      mittel: 60,
      hoch: 120,
      super: 240,
      ultra: 480,
    });
  });

  it("leaves time for the checks and the pull request after it", () => {
    for (const { maxWallClockMs } of [
      DEFAULT_RUN_BUDGET,
      ...Object.values(CODING_RUN_BUDGET),
    ])
      expect(
        maxWallClockMs - workTimeMs(maxWallClockMs),
      ).toBeGreaterThanOrEqual(40 * MINUTE);
  });

  it("ends as much sooner as the run has already worked", () => {
    const now = Date.parse("2026-12-22T08:00:00Z");
    const budget = {
      maxModelCalls: null,
      usedModelCalls: 0,
      maxToolCalls: null,
      usedToolCalls: 0,
      maxWallClockMs: 120 * MINUTE,
      usedWallClockMs: 25 * MINUTE,
    };

    expect(workUntil(budget, now)).toBe(now + 35 * MINUTE);
    expect(workUntil({ ...budget, usedWallClockMs: 90 * MINUTE }, now)).toBe(
      now - 30 * MINUTE,
    );
  });

  it("has no end when the run has no time budget", () => {
    expect(workUntil(null, 0)).toBeUndefined();
  });
});

describe("the calls a run's work may make", () => {
  it("are all but a reserve for its last answer and its verdict", () => {
    expect([40, 80, 160, 300, 500].map(workCalls)).toEqual([
      32, 72, 144, 270, 450,
    ]);
  });

  it("count what the loop made in earlier slices once", () => {
    // 100 of 160 calls are used, 70 of them by this loop; 16 are kept back.
    expect(callsWithin({ max: 160, used: 100, own: 70 })).toBe(114);
    // Nothing left: the loop may only stay where it is.
    expect(callsWithin({ max: 160, used: 150, own: 70 })).toBe(70);
  });

  it("are not limited by a run without such a ceiling", () => {
    expect(callsWithin({ max: null, used: 900, own: 900 })).toBe(Infinity);
  });
});
