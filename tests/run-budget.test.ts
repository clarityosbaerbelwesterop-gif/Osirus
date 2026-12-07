import { describe, expect, it } from "vitest";
import {
  CODING_RUN_BUDGET,
  DEFAULT_RUN_BUDGET,
  runBudgetFor,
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
