import { policyOfStage } from "../strategy/runtime";

// Runs keep working when nobody watches.
//
// The request that starts a run drives it while the browser stays connected;
// a closed tab used to leave the rest to the scheduler, whose next tick could
// be an hour away (the hourly pulse; the cron is daily). Now the request asks
// for a tick the moment it ends with work left, and a tick that moved a
// person's run asks for the next one, until nothing moves.

/** Statuses with work a tick can claim (not waiting on a person). */
const WORKING = new Set([
  "created",
  "planning",
  "queued",
  "running",
  "verifying",
  "repairing",
  "cancelling",
]);

export function needsBackground(status: string | null | undefined) {
  return WORKING.has(String(status ?? ""));
}

/**
 * A person's run, not a strategy trial. policyOfStage always returns a
 * policy (the baseline when none is stored), so it cannot tell them apart;
 * only Foundry trials carry their own model.
 */
export function isProductStage(
  stageInput: Record<string, unknown> | undefined,
) {
  return !policyOfStage(stageInput).model;
}

/**
 * A scheduler tick's slice, counted from the tick's start: it takes no stage
 * after it and ends a call still in flight at it. The route is configured for
 * 300 s; the rest is room to checkpoint, settle and ask for the next tick.
 * Mutable for tests only.
 */
export const TICK_SLICE = { budgetMs: 240_000 };

/**
 * Why a tick's calls were ended at its deadline: its time is up, not the
 * work's. The arms read it as a slice deadline (arms/base.ts SLICE_DEADLINES)
 * and keep the work for the next tick.
 */
export const BACKGROUND_BUDGET = "background_budget";

/**
 * Whether a tick asks for the next one, and whether that next tick is charged
 * to the Foundry's daily envelope (only Foundry, pulse or RSI work is: a
 * person's run never spends the research budget).
 *
 * A person's run keeps the chain going for as long as it moves, up to the
 * hard cap; its own ceilings end it (run-budget.ts, up to eight hours for a
 * Code task). Product chains used to stop after 60 ticks, about four hours,
 * a limit from when runs had thirty minutes.
 */
export function chainDecision(input: {
  chain: number;
  maxChain: number;
  /** Stages of people's runs (not strategy trials) this tick moved. */
  productMoved: number;
  foundry: boolean;
  pulse: boolean;
  rsi: boolean;
}) {
  if (input.chain >= input.maxChain) return { chained: false, charge: false };
  const research = input.foundry || input.pulse || input.rsi;
  const product = input.productMoved > 0;
  return { chained: research || product, charge: research };
}
