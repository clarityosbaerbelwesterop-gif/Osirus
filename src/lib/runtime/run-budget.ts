import { parseEffort, type EffortId } from "../product/surfaces";
import type { RunAllowance } from "./dispatch";

// The ceilings a run gets when it is created (osirus.consume_budget enforces
// them). They are a runaway guard, not the bill: what a person may spend is
// their plan's 5-hour and weekly quota, checked on every call.
//
// Owner's request 2026-12-06: Code must be able to work through a task on its
// own. 40 model calls in 30 minutes ended long Code tasks early -- a strong
// model such as Kimi K3.1 Pro takes 20 to 80 seconds a call -- so a coding run
// gets ceilings by its effort, and an autonomous one at least "hoch".
//
// The time counts since migration 044: what the run's slices worked, not what
// it waited. A run never meets that ceiling in the middle of its work. Its
// working time ends a reserve earlier (workTimeMs), the work closes with an
// answer of its own, and the reserve is for what follows: the checks, the
// pull request, the verdict.

export type RunBudget = {
  maxModelCalls: number;
  maxToolCalls: number;
  maxAttempts: number;
  maxRepairRounds: number;
  maxWallClockMs: number;
};

const MINUTE = 60 * 1000;

/**
 * Every run that is not a coding task. Its time is what its sixty attempts of
 * one slice (four minutes) could take anyway: counting the time ends none of
 * these runs earlier than before.
 */
export const DEFAULT_RUN_BUDGET: RunBudget = {
  maxModelCalls: 40,
  maxToolCalls: 100,
  maxAttempts: 60,
  maxRepairRounds: 4,
  maxWallClockMs: 240 * MINUTE,
};

/** Kept back for four checks of ten minutes each and what follows them. */
const TIME_RESERVE_MS = 60 * MINUTE;
/** A short run keeps back this share of its time instead. */
const TIME_RESERVE_SHARE = 0.6;

/** How long a run may work on its task, of the time it has in all. */
export function workTimeMs(maxWallClockMs: number) {
  return (
    maxWallClockMs -
    Math.min(TIME_RESERVE_MS, maxWallClockMs * TIME_RESERVE_SHARE)
  );
}

/**
 * When the run's working time is over (epoch ms), seen from `now`. Undefined
 * when its time is not limited.
 */
export function workUntil(
  budget: RunAllowance | null | undefined,
  now: number,
): number | undefined {
  if (!budget || budget.maxWallClockMs === null) return undefined;
  return now + workTimeMs(budget.maxWallClockMs) - budget.usedWallClockMs;
}

/** Kept back for the calls after the work: its last answer, the verdict. */
function callReserve(max: number) {
  return Math.max(8, Math.round(max * 0.1));
}

/** The model calls one piece of work may make, of a run's in all. */
export function workCalls(maxModelCalls: number) {
  return Math.max(1, maxModelCalls - callReserve(maxModelCalls));
}

/**
 * The most calls a loop may reach, so that it ends with its own answer and
 * the run's ceiling never ends it without one. `own` is what this loop has
 * made so far; `used` holds them too, and every other call of the run.
 */
export function callsWithin(input: {
  max: number | null;
  used: number;
  own: number;
}) {
  if (input.max === null) return Number.POSITIVE_INFINITY;
  const left = input.max - input.used - callReserve(input.max);
  return input.own + Math.max(0, left);
}

export const CODING_RUN_BUDGET: Record<EffortId, RunBudget> = {
  // Work for 30 minutes, 1, 2, 4 and 8 hours, plus the reserve.
  leicht: { ...DEFAULT_RUN_BUDGET, maxWallClockMs: 75 * MINUTE },
  mittel: {
    maxModelCalls: 80,
    maxToolCalls: 200,
    maxAttempts: 100,
    maxRepairRounds: 4,
    maxWallClockMs: 120 * MINUTE,
  },
  hoch: {
    maxModelCalls: 160,
    maxToolCalls: 400,
    maxAttempts: 160,
    maxRepairRounds: 6,
    maxWallClockMs: 180 * MINUTE,
  },
  super: {
    maxModelCalls: 300,
    maxToolCalls: 750,
    maxAttempts: 240,
    maxRepairRounds: 8,
    maxWallClockMs: 300 * MINUTE,
  },
  ultra: {
    maxModelCalls: 500,
    maxToolCalls: 1200,
    maxAttempts: 360,
    maxRepairRounds: 10,
    maxWallClockMs: 540 * MINUTE,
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
