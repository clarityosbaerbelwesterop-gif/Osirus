// The work loop of one bot turn, without server imports (unit tested).
//
// The bot plans, runs the reads it may run without asking, looks at what
// came back and plans again, until the task needs no more tools or a limit
// is reached. Everything that changes something or reaches other people is
// collected instead and ends the loop: it goes on one card the person
// approves. Nothing here ever runs such a call.

import {
  WORK_LIMITS,
  callKey,
  partitionCalls,
  sourceOf,
  type BotToolStep,
  type PlannedCall,
  type WorkLimits,
} from "./bot-tool-plan";

export type WorkStepEvent =
  | { phase: "running"; step: Omit<BotToolStep, "status"> }
  | { phase: "finished"; step: BotToolStep };

export type WorkLoopDeps = {
  /** One planning round: the calls to make next, [] when done. Throws when no model answers. */
  plan: (steps: readonly BotToolStep[], left: number) => Promise<PlannedCall[]>;
  /** Runs one read the person allowed; returns its fenced result or throws. */
  read: (call: PlannedCall, signal: AbortSignal) => Promise<string>;
  /** Whether this tool only reads and may run without asking. */
  autoRuns: (toolId: string) => boolean;
  /** "server: tool", for the step list. */
  labelOf: (toolId: string) => string;
  newId: () => string;
  /** A step starts or ends, for the live list in the chat. */
  onStep?: (event: WorkStepEvent) => void;
  /** A failed read, said so the person understands it. */
  errorText?: (error: unknown) => string;
  signal?: AbortSignal;
  now?: () => number;
  limits?: Partial<WorkLimits>;
};

export type WorkLoopResult = {
  steps: BotToolStep[];
  /** Calls that wait for the person, in the order planned. */
  actions: PlannedCall[];
  /** Why the loop ended, for the operator log. */
  stoppedBy: "done" | "steps" | "rounds" | "time" | "aborted" | "planner";
};

/**
 * Runs the loop. `first` is the first round's plan when it was made ahead
 * (while the rest of the turn was prepared); null plans it here.
 */
export async function runWorkLoop(
  first: readonly PlannedCall[] | null,
  deps: WorkLoopDeps,
): Promise<WorkLoopResult> {
  const limits = { ...WORK_LIMITS, ...deps.limits };
  const now = deps.now ?? Date.now;
  const deadline = now() + limits.budgetMs;
  const steps: BotToolStep[] = [];
  const actions: PlannedCall[] = [];
  const seen = new Set<string>();
  const sourcesRead = new Set<string>();
  const used = () => steps.length + actions.length;
  const end = (stoppedBy: WorkLoopResult["stoppedBy"]): WorkLoopResult => ({
    steps,
    actions,
    stoppedBy,
  });

  let calls: readonly PlannedCall[] | null = first;
  let rounds = first ? 1 : 0;
  for (;;) {
    if (deps.signal?.aborted) return end("aborted");
    if (calls === null) {
      if (rounds >= limits.rounds) return end("rounds");
      if (now() >= deadline) return end("time");
      rounds += 1;
      try {
        calls = await deps.plan(steps, limits.steps - used());
      } catch {
        // No planner answered (a quota, a provider outage): the bot answers
        // with what it has instead of failing the turn.
        return end("planner");
      }
    }
    const fresh = calls.filter((call) => !seen.has(callKey(call)));
    if (!fresh.length) return end("done");
    const { run, ask } = partitionCalls({
      calls: fresh,
      autoRuns: deps.autoRuns,
      sourcesRead,
      tainted: steps.length > 0,
    });
    const room = Math.max(
      0,
      Math.min(limits.parallelReads, limits.steps - used()),
    );
    const batch = run.slice(0, room);
    // An action planned together with the reads it depends on is planned
    // again once their results are in, so its text can use them. Without
    // room for another round it goes on the card as planned.
    const planAgain =
      batch.length > 0 &&
      rounds < limits.rounds &&
      used() + batch.length < limits.steps;
    if (!planAgain || !batch.length) {
      for (const call of ask) {
        if (used() >= limits.steps) break;
        seen.add(callKey(call));
        actions.push(call);
      }
    }
    if (batch.length) {
      if (now() >= deadline) return end("time");
      for (const call of batch) seen.add(callKey(call));
      const finished = await Promise.all(
        batch.map((call) => readOne(call, deps, limits, deadline, now)),
      );
      for (const step of finished) {
        steps.push(step);
        sourcesRead.add(sourceOf(step.toolId));
      }
    }
    if (actions.length) return end("done");
    if (deps.signal?.aborted) return end("aborted");
    if (!batch.length) return end("done");
    if (used() >= limits.steps) return end("steps");
    calls = null;
  }
}

async function readOne(
  call: PlannedCall,
  deps: WorkLoopDeps,
  limits: WorkLimits,
  deadline: number,
  now: () => number,
): Promise<BotToolStep> {
  const base = {
    id: deps.newId(),
    toolId: call.toolId,
    label: deps.labelOf(call.toolId),
    arguments: call.arguments,
    reason: call.reason,
  };
  deps.onStep?.({ phase: "running", step: base });
  const timeout = AbortSignal.timeout(
    Math.max(1_000, Math.min(limits.callMs, deadline - now())),
  );
  const signal = deps.signal
    ? AbortSignal.any([timeout, deps.signal])
    : timeout;
  let step: BotToolStep;
  try {
    const result = await deps.read(call, signal);
    step = {
      ...base,
      status: "done",
      result: result.slice(0, limits.resultChars),
    };
  } catch (error) {
    step = {
      ...base,
      status: "failed",
      error: deps.errorText
        ? deps.errorText(error)
        : error instanceof Error
          ? error.message.slice(0, 240)
          : "tool_failed",
    };
  }
  deps.onStep?.({ phase: "finished", step });
  return step;
}
