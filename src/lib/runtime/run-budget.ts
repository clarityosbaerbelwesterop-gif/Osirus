import { parseEffort, type EffortId } from "../product/surfaces";

// The ceilings a run gets when it is created (osirus.consume_budget enforces
// them). They are a runaway guard, not the bill: what a person may spend is
// their plan's 5-hour and weekly quota, checked on every call.
//
// Owner's request 2026-12-06: Code must be able to work through a task on its
// own. 40 model calls in 30 minutes ended long Code tasks early -- a strong
// model such as Kimi K3.1 Pro takes 20 to 80 seconds a call -- so a coding run
// gets ceilings by its effort, and an autonomous one at least "hoch".

export type RunBudget = {
  maxModelCalls: number;
  maxToolCalls: number;
  maxAttempts: number;
  maxRepairRounds: number;
  maxWallClockMs: number;
};

const MINUTE = 60 * 1000;

/** Every run that is not a coding task (unchanged). */
export const DEFAULT_RUN_BUDGET: RunBudget = {
  maxModelCalls: 40,
  maxToolCalls: 100,
  maxAttempts: 60,
  maxRepairRounds: 4,
  maxWallClockMs: 30 * MINUTE,
};

export const CODING_RUN_BUDGET: Record<EffortId, RunBudget> = {
  leicht: { ...DEFAULT_RUN_BUDGET },
  mittel: {
    maxModelCalls: 80,
    maxToolCalls: 200,
    maxAttempts: 100,
    maxRepairRounds: 4,
    maxWallClockMs: 60 * MINUTE,
  },
  hoch: {
    maxModelCalls: 160,
    maxToolCalls: 400,
    maxAttempts: 160,
    maxRepairRounds: 6,
    maxWallClockMs: 120 * MINUTE,
  },
  super: {
    maxModelCalls: 300,
    maxToolCalls: 750,
    maxAttempts: 240,
    maxRepairRounds: 8,
    maxWallClockMs: 240 * MINUTE,
  },
  ultra: {
    maxModelCalls: 500,
    maxToolCalls: 1200,
    maxAttempts: 360,
    maxRepairRounds: 10,
    maxWallClockMs: 480 * MINUTE,
  },
};

function record(value: unknown): Record<string, unknown> | null {
  let row = value;
  if (typeof row === "string") {
    try {
      row = JSON.parse(row) as unknown;
    } catch {
      return null;
    }
  }
  return row && typeof row === "object"
    ? (row as Record<string, unknown>)
    : null;
}

/** The ceilings for a run, from its stored input (surface, coding effort). */
export function runBudgetFor(runInput: unknown): RunBudget {
  const row = record(runInput);
  if (!row || row.surface !== "coding") return { ...DEFAULT_RUN_BUDGET };
  const coding = record(row.coding);
  const effort = parseEffort(coding?.effort) ?? "mittel";
  const autonomous = coding?.permission === "autonomous";
  const order = ["leicht", "mittel", "hoch", "super", "ultra"] as const;
  const chosen =
    autonomous && order.indexOf(effort) < order.indexOf("hoch")
      ? "hoch"
      : effort;
  return { ...CODING_RUN_BUDGET[chosen] };
}
