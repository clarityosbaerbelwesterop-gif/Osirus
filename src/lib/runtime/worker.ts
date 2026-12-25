import "server-only";
import { armFor } from "../arms/registry";
import type {
  ArmId,
  ArmRuntime,
  ArmStageContext,
  RuntimeIdentity,
  StageOutcome,
} from "../arms/types";
import { MemoryOS } from "../memory/os";
import { providerRefusalOf, refusalDelaySeconds } from "../models/provider";
import {
  providerWait,
  readProviderWait,
  waitsForProvider,
} from "./provider-wait";
import { freeRoleModels } from "../models/free";
import { UnoRouterProvider } from "../models/unorouter";
import type { ModelProvider } from "../models/provider";
import { codeModeProviderOptions } from "../gateway/code-modes";
import { GatewayProvider } from "../gateway/provider";
import { onOwnKey } from "../byok/messages";
import { withRunOwnKeys } from "../byok/store";
import { isGatewayRef } from "../gateway/providers";
import { unoRouterOnly } from "../env";
import { unpinnedProvider } from "./unpinned";
import type { Verdict } from "../verification/engine";
import {
  checkpointStageBudget,
  claimNextStage,
  finishAttempt,
  runIsPaused,
  heartbeatAttempt,
  nextRetryInMs,
  returnSlice,
  type BudgetOutcome,
  type ClaimedWork,
} from "./dispatch";
import { reportRun } from "../coding/report-run";
import { isRunReport } from "../coding/run-report";
import { runtimeErrorCode } from "./errors";
import { sandboxErrorSummary } from "../sandbox/error-summary";
import { RuntimeRepository } from "./repository";
import { SkillRepository } from "../skills/repository";
import {
  budgetStopReason,
  pendingBudgetOf,
  retryAttemptsLeft,
  runBudgetAttempts,
  settlementFor,
} from "./settlement";
import { workUntil } from "./run-budget";
import type { RuntimePacket } from "./types";
import { policyOfStage } from "../strategy/runtime";
import { forUser } from "../billing/enforce";

// The slice loop.
//
// This is what replaced running a whole run inside one HTTP request. A worker
// claims one stage, executes it under a lease it keeps renewing, settles it
// through osirus.finish_attempt, and repeats until either the work is gone or
// the request is close enough to its deadline that starting another stage
// would risk being killed mid-write.
//
// Two rules hold everywhere below and are the reason the loop is safe to run
// from several places at once:
//
//   1. Nothing is written for a stage whose lease we no longer hold. A failed
//      heartbeat aborts the stage and the result is discarded, because by then
//      another worker owns the stage and may have moved past it.
//   2. A stage only ever changes status through finish_attempt, which is
//      fenced on the lease token. A worker cannot leave a stage in a state the
//      claim scan disagrees with.
//   3. Model, tool, attempt and time consumption for a slice commits in the
//      same transaction as that slice's checkpoint, and only after the lease
//      still holds. A crash cannot record the charge while the resume still
//      sees the previous checkpoint, and it cannot leave a settled slice
//      uncounted.

/** Renewal cadence as a fraction of the lease. */
const HEARTBEAT_DIVISOR = 3;

/** Refuse to start another stage with less than this left before the deadline. */
const STAGE_HEADROOM_MS = 20_000;
/** The longest a worker waits in place for a parked stage's retry. */
// A provider's transient refusal parks a stage for about a minute: waiting
// in the same slice is cheaper than ending it and leaving the run with no
// driver (live 2026-12-05, Kimi K3.1 Pro: 60 s after provider_unavailable).
const MAX_RETRY_WAIT_MS = 90_000;

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

export type SliceResult = {
  claimed: number;
  completed: number;
  failed: number;
  /** Stopped because the deadline approached, not because work ran out. */
  yielded: boolean;
  /** Nothing was claimable on the first attempt. */
  idle: boolean;
  /** Set to the exhausted budget dimension when a ceiling stopped the slice. */
  exhausted?: string | null;
};

export type DriveInput = {
  /** Null claims across runs; the scheduler uses that, a request does not. */
  runId: string | null;
  workerId: string;
  deadlineAt: number;
  signal: AbortSignal;
  leaseSeconds?: number;
  maxStages?: number;
  emit?: (packet: RuntimePacket) => void | Promise<void>;
  correlationId?: string;
  /** Supplied by the request path, which already knows who is calling. */
  identity?: RuntimeIdentity;
};

/**
 * The subset of run state that survives a checkpoint and a resume, from one
 * slice to the next and from one stage to the next. A key that is not here is
 * gone with the slice that wrote it (tests/durable-state.test.ts finds every
 * key the arms write and holds it against this list).
 */
export const DURABLE_STATE_KEYS: ReadonlySet<string> = new Set([
  "analysis",
  "plan",
  "answer",
  "answers",
  "assistantMessageId",
  "memoryContext",
  "memoryItemIds",
  "skillContext",
  "skillIds",
  "outline",
  "retrieved",
  "verdict",
  "repairRound",
  "repairInstruction",
  "testResult",
  "buildResult",
  "toolEvidence",
  "agentSteps",
  "loopState",
  "sandbox",
  "workspace",
  "checkRuns",
  "workspaceDiff",
  "hiddenCheck",
  "buildContract",
  "qaReport",
  "taskModel",
  "planGraph",
  "critique",
  "handoff",
  "planResolutions",
  "thinkingDepth",
  // Research state has to survive a slice boundary: the verify stage is
  // often claimed by a different request than the synthesis that wrote it.
  "researchPlan",
  "researchClaims",
  "researchCoverage",
  "researchLedger",
  "mathFormalization",
  // What a bug-fix run reproduced, for the verifier's gate.
  "reproductionArtifacts",
  // The agent engine's session (lib/engine). Without it every slice opened a
  // new one: the engine at work was ended and the task began again.
  "engine",
  "engineOff",
  "engineDeliveryAsked",
  // How a Code run's work stands, for its delivery and its report
  // (coding/self-check.ts, coding/deliver-run.ts).
  "selfCheck",
  "delivery",
  "deliveryProblem",
  "unfinished",
  // What a cloud agent has to be told, and what of its earlier work is in
  // this workspace (cloud-agents/run-work.ts).
  "cloudAgentRestored",
  "cloudAgentMissing",
  // How often in a row the model provider refused (runtime/provider-wait.ts).
  "providerWait",
]);

function durableState(state: Record<string, unknown>) {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(state)) {
    if (DURABLE_STATE_KEYS.has(key)) output[key] = value;
  }
  return output;
}

function identityFor(work: ClaimedWork): RuntimeIdentity {
  return {
    userId: work.requestedBy,
    organizationId: work.organizationId,
    workspaceId: work.workspaceId,
  };
}

/**
 * Keeps a lease alive while a stage runs, and aborts the stage the moment the
 * lease is gone.
 */
class LeaseGuard {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lost = false;
  readonly controller = new AbortController();

  constructor(
    private readonly work: ClaimedWork,
    private readonly leaseSeconds: number,
    parent: AbortSignal,
  ) {
    if (parent.aborted) this.controller.abort(parent.reason);
    else {
      parent.addEventListener(
        "abort",
        () => this.controller.abort(parent.reason),
        { once: true },
      );
    }
  }

  start() {
    const every = Math.max(
      1000,
      Math.floor((this.leaseSeconds * 1000) / HEARTBEAT_DIVISOR),
    );
    this.timer = setInterval(() => {
      void heartbeatAttempt({
        attemptId: this.work.attemptId,
        leaseToken: this.work.leaseToken,
        leaseSeconds: this.leaseSeconds,
      })
        .then((renewed) => {
          if (renewed) return;
          this.lost = true;
          this.controller.abort(new Error("lease_lost"));
        })
        .catch(() => {
          // A transient database error is not proof the lease is gone. The
          // lease expiring on its own is what reclaims the stage.
        });
    }, every);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get leaseLost() {
    return this.lost;
  }
}

/** A stage whose failure the run survives: its policy says to skip it. */
function skippable(work: ClaimedWork) {
  return work.failurePolicy === "skip_stage";
}

type ClaimedStageInput = {
  work: ClaimedWork;
  identity: RuntimeIdentity;
  leaseSeconds: number;
  signal: AbortSignal;
  /** When the driving slice ends (arms/types.ts ArmStageContext). */
  deadlineAt?: number;
  emit?: DriveInput["emit"];
  correlationId?: string;
};

type ClaimedStageResult = {
  settled: boolean;
  outcome: StageOutcome;
  budget: BudgetOutcome | null;
};

/** A stage, with the person's own keys when the run is pinned to one. */
export async function executeClaimedStage(
  input: ClaimedStageInput,
): Promise<ClaimedStageResult> {
  const pinned = input.work.stageInput.pinnedModel;
  return withRunOwnKeys(
    input.identity,
    typeof pinned === "string" ? pinned : null,
    () => executeStage(input),
  );
}

async function executeStage(
  input: ClaimedStageInput,
): Promise<ClaimedStageResult> {
  const { work, identity } = input;
  const repository = new RuntimeRepository(identity.userId);
  const guard = new LeaseGuard(work, input.leaseSeconds, input.signal);

  const stagePolicy = policyOfStage(work.stageInput);
  const pinnedModel =
    typeof work.stageInput.pinnedModel === "string"
      ? work.stageInput.pinnedModel
      : null;
  const baseProvider: ModelProvider = pinnedModel
    ? isGatewayRef(pinnedModel) || unoRouterOnly()
      ? new GatewayProvider({
          ref: pinnedModel,
          // Code's mode: each role on its own models (code-modes.ts).
          ...codeModeProviderOptions(pinnedModel, work.stageInput.codeMode),
          autoFallback: true,
          // The platform picked it: route around a model failing right now.
          ...(work.stageInput.modelAuto === true
            ? { routeByHealth: true }
            : {}),
        })
      : new UnoRouterProvider({
          model: pinnedModel,
          fallback: false,
          priority: "P0",
        })
    : stagePolicy.model
      ? new UnoRouterProvider({
          model: stagePolicy.model,
          // M48: a model per role, from the free-model allowlist only.
          roleModels: freeRoleModels(stagePolicy.genome.modelUse?.roles),
          maxRateLimitWaitSeconds: 60,
          // M49: a strategy trial (Foundry / RSI) is P4 -- it yields free
          // model capacity to user requests.
          priority: "P4",
        })
      : unpinnedProvider();
  const runtime: ArmRuntime = {
    // Billing: a user's own run spends their 5-hour/weekly budget.
    provider: stagePolicy.model
      ? baseProvider
      : forUser(baseProvider, identity.userId),
    repository,
    memory: new MemoryOS(identity.userId),
    skills: new SkillRepository(identity.userId),
    activity: async (type, summary, data = {}, visibility = "user") => {
      const event = await repository.appendEvent({
        runId: work.runId,
        stageId: work.stageId,
        type,
        visibility,
        summary,
        data,
        correlationId: input.correlationId ?? work.runId,
      });
      await input.emit?.({ kind: "event", event });
      return event;
    },
    emitDelta: async (text) => {
      await input.emit?.({ kind: "delta", runId: work.runId, text });
    },
    attachments: {
      retrieve: async (query) => {
        const { retrieveAttachmentChunks } =
          await import("../attachments/store");
        return retrieveAttachmentChunks(identity, query);
      },
    },
  };

  await repository.startIfQueued(work.runId);
  const checkpoint = await repository.loadLatestCheckpoint(work.runId);
  const state: Record<string, unknown> = { ...(checkpoint?.state ?? {}) };

  const armId = (work.stageInput.armId as ArmId | undefined) ?? "general";
  const arm = armFor(armId);
  const startedAt = Date.now();
  const context: ArmStageContext = {
    identity,
    work,
    runtime,
    signal: guard.controller.signal,
    deadlineAt: input.deadlineAt,
    workUntil: workUntil(work.budget, startedAt),
    state,
  };

  await runtime.activity(
    "stage.started",
    work.stageName,
    {
      armId,
      stageKind: work.stageInput.stageKind,
      attempt: work.attemptNumber,
    },
    "internal",
  );

  guard.start();
  let outcome: StageOutcome;
  try {
    outcome = await arm.executeStage(context);
  } catch (error) {
    const refusal = providerRefusalOf(error);
    outcome =
      refusal?.transient && !guard.leaseLost
        ? {
            // A rate limit or outage outside the agent loop: park the stage
            // for as long as the provider asked, without spending an attempt.
            kind: "BLOCKED",
            reason: `provider_${refusal.code}`,
            retryAfterSeconds: refusalDelaySeconds(refusal),
          }
        : {
            kind: "FAILED",
            failureClass: refusal
              ? `provider_${refusal.code}`
              : runtimeErrorCode(error),
            error: error instanceof Error ? error.message : "stage_failed",
            // An aborted stage is not a failure of the work; it is this
            // worker losing the right to do it. Either way the next claim
            // decides. A permanent provider refusal will not heal on retry.
            retryable: !guard.leaseLost && !refusal,
          };
  } finally {
    guard.stop();
  }
  const workedMs = Date.now() - startedAt;

  // The run's model is on the person's own key (bring your own key): a
  // refusal by their provider is theirs to fix, and the record says so. The
  // screen reads this class (ui/labels.ts) instead of blaming the operator.
  if (
    outcome.kind === "FAILED" &&
    onOwnKey(pinnedModel) &&
    outcome.failureClass.startsWith("provider_")
  )
    outcome = {
      ...outcome,
      failureClass: `own_key_${outcome.failureClass.slice("provider_".length)}`,
    };

  // Production 2026-11-25: a free-plan run ended "stage_failed" in 9 s and
  // nothing said why; its rows went with the deleted test account. A failed
  // stage now leaves its class and a short, redacted cause in the log.
  if (outcome.kind === "FAILED")
    console.warn(
      JSON.stringify({
        event: "runtime.stage_failed",
        armId,
        stageKind: work.stageInput.stageKind ?? null,
        attempt: work.attemptNumber,
        failureClass: outcome.failureClass,
        retryable: outcome.retryable,
        cause: sandboxErrorSummary(new Error(outcome.error)).message,
      }),
    );

  // Rule 1: the lease is gone, so nothing this slice produced may be written.
  if (guard.leaseLost) {
    return { settled: false, outcome, budget: null };
  }

  // A provider's refusal parks the stage, longer each time it repeats, and
  // the person reads why nothing moves. A slice that worked before it was
  // refused counts like any other, and its refusal is the first in a row.
  const pending = pendingBudgetOf(state);
  const worked = pending.modelCalls + pending.toolCalls > 0;
  if (waitsForProvider(outcome)) {
    const waiting = providerWait(
      outcome,
      worked ? null : readProviderWait(state.providerWait),
    );
    outcome = waiting.outcome;
    state.providerWait = waiting.wait;
    if (waiting.line)
      await runtime
        .activity("stage.waiting", waiting.line, {}, "user")
        .catch(() => undefined);
  } else delete state.providerWait;

  if (outcome.kind === "COMPLETE" && outcome.verdict) {
    await persistVerdict({
      repository,
      work,
      identity,
      verdict: outcome.verdict,
    });
  }

  const settlement = settlementFor(
    outcome,
    Date.now(),
    retryAttemptsLeft({
      attemptCount: work.attemptCount,
      attemptNumber: work.attemptNumber,
      maxAttempts: work.maxAttempts,
    }),
    skippable(work),
  );
  const settled = await finishAttempt({
    attemptId: work.attemptId,
    leaseToken: work.leaseToken,
    attemptStatus: settlement.attemptStatus,
    stageStatus: settlement.stageStatus,
    output: settlement.output,
    failureClass: settlement.failureClass ?? null,
    lastError: settlement.lastError ?? null,
    retryDelaySeconds: settlement.retryDelaySeconds,
  });

  if (!settled) {
    // Lost the lease between the last heartbeat and the write. The stage now
    // belongs to someone else; say so and leave it alone.
    await runtime
      .activity(
        "stage.lease_lost",
        `${work.stageName} was reclaimed by another worker`,
        { attempt: work.attemptNumber },
        "internal",
      )
      .catch(() => undefined);
    return { settled: false, outcome, budget: null };
  }

  if (waitsForProvider(outcome) && !worked)
    await returnSlice(work.stageId).catch(() => undefined);

  // Charge and checkpoint together. The pending delta stays off the
  // durable state: the resume computes a fresh delta from the loop counts
  // this write persists, and the attempt id makes a replay of this commit
  // charge nothing. The run-budget attempt is part of that charge, so a
  // crash after the checkpoint cannot leave the slice uncounted.
  const budget = await checkpointStageBudget({
    runId: work.runId,
    stageId: work.stageId,
    attemptId: work.attemptId,
    // checkpoints_label_check caps the column at 160.
    label: `${work.stageName}:${outcome.kind.toLowerCase()}`.slice(0, 160),
    state: durableState(state),
    modelCalls: pending.modelCalls,
    toolCalls: pending.toolCalls,
    attempts: runBudgetAttempts(outcome, worked),
    wallClockMs: workedMs,
  }).catch(() => null);

  await runtime
    .activity(
      outcome.kind === "FAILED" ? "stage.failed" : "stage.completed",
      outcome.kind === "FAILED"
        ? "Dieser Schritt konnte nicht abgeschlossen werden"
        : `${work.stageName} complete`,
      { armId, outcome: outcome.kind, stage: work.stageName },
      outcome.kind === "FAILED" ? "user" : "internal",
    )
    .catch(() => undefined);

  return { settled: true, outcome, budget };
}

async function persistVerdict(input: {
  repository: RuntimeRepository;
  work: ClaimedWork;
  identity: RuntimeIdentity;
  verdict: Verdict;
}) {
  const { repository, work, identity, verdict } = input;
  await repository
    .recordVerification({
      stageId: work.stageId,
      status: verdict.status,
      verification: {
        summary: verdict.summary,
        checks: verdict.checks,
      },
    })
    .catch(() => undefined);
  await repository
    .createArtifact({
      organizationId: identity.organizationId,
      workspaceId: identity.workspaceId,
      sessionId: work.sessionId,
      runId: work.runId,
      kind: "verification",
      title: `Verification: ${work.stageName}`,
      contentType: "application/json",
      content: {
        status: verdict.status,
        summary: verdict.summary,
        checks: verdict.checks,
      },
      provenance: {
        stageId: work.stageId,
        attemptId: work.attemptId,
        producedBy: "VerificationEngine",
      },
    })
    .catch(() => undefined);
}

/**
 * Claim and execute stages until the work runs out or the deadline nears.
 *
 * Returning without having drained the queue is normal, not a failure: the
 * next request, poll or scheduler tick picks the run up where this left it.
 */
export async function driveSlices(input: DriveInput): Promise<SliceResult> {
  const leaseSeconds = input.leaseSeconds ?? 60;
  const maxStages = input.maxStages ?? 64;
  const result: SliceResult = {
    claimed: 0,
    completed: 0,
    failed: 0,
    yielded: false,
    idle: false,
    exhausted: null,
  };

  while (result.claimed < maxStages) {
    if (input.runId && (await runIsPaused(input.runId).catch(() => false))) {
      result.yielded = true;
      break;
    }
    if (input.signal.aborted) {
      result.yielded = true;
      break;
    }
    if (Date.now() + STAGE_HEADROOM_MS >= input.deadlineAt) {
      result.yielded = true;
      break;
    }

    const work = await claimNextStage({
      workerId: input.workerId,
      leaseSeconds,
      runId: input.runId,
    });
    if (!work) {
      // A stage parked for a short retry is this worker's to pick up again.
      // Ending the slice here would leave the run with no driver at all.
      const retryIn = input.runId
        ? await nextRetryInMs(input.runId).catch(() => null)
        : null;
      if (
        retryIn !== null &&
        retryIn <= MAX_RETRY_WAIT_MS &&
        Date.now() + retryIn + STAGE_HEADROOM_MS < input.deadlineAt
      ) {
        await pause(retryIn + 250, input.signal);
        continue;
      }
      result.idle = result.claimed === 0;
      break;
    }
    result.claimed += 1;

    const identity = input.identity ?? identityFor(work);
    // A supplied identity must still own the work it was handed. The request
    // path passes its own caller; the claim is scoped to that caller's run, so
    // a mismatch means the scope was wrong and the safe answer is the row.
    const effective =
      identity.userId === work.requestedBy ? identity : identityFor(work);

    const { settled, outcome, budget } = await executeClaimedStage({
      work,
      identity: effective,
      leaseSeconds,
      signal: input.signal,
      deadlineAt: input.deadlineAt,
      emit: input.emit,
      correlationId: input.correlationId,
    });

    if (!settled) {
      result.yielded = true;
      break;
    }
    if (outcome.kind === "FAILED") {
      result.failed += 1;
      if (!outcome.retryable && !skippable(work)) break;
    } else if (outcome.kind === "COMPLETE") {
      result.completed += 1;
    } else if (outcome.kind === "WAITING") {
      // Parked on something outside the engine. Another stage may still be
      // runnable, so keep going rather than ending the slice here.
      continue;
    }

    // The attempt was charged with the checkpoint. A ceiling that is checked
    // and then ignored is not a ceiling. Stop the slice here and let the run
    // be finalised as blocked on its budget.
    const stop = budgetStopReason(outcome, budget);
    if (stop) {
      result.exhausted = stop;
      break;
    }
  }

  return result;
}

export type RunCompletion = {
  status: "completed" | "failed" | "waiting_for_approval" | "running";
  reason: string;
  settled: number;
  total: number;
};

/**
 * Decide whether a run is finished, and record it if so.
 *
 * Deliberately separate from the slice loop: several workers may drive the
 * same run, and only the one that finds every stage settled may close it.
 */
async function finalizeRunCore(input: {
  identity: RuntimeIdentity;
  runId: string;
  exhausted?: string | null;
}): Promise<RunCompletion> {
  const repository = new RuntimeRepository(input.identity.userId);
  const progress = await repository.stageProgress(input.runId);
  const run = await repository.getRun(input.runId);
  // The report comes first: whoever watches the run stops looking when its
  // status says it is over.
  const fail = async (error: { errorCode: string; errorMessage: string }) => {
    await reportRun(repository, input.runId, { outcome: "failed", ...error });
    await repository.transitionRun(input.runId, "failed", error);
  };

  if (!run || isSettledRun(run.status)) {
    return {
      status: (run?.status as RunCompletion["status"]) ?? "failed",
      reason: "already_settled",
      settled: progress.settled,
      total: progress.total,
    };
  }

  if (run.cancel_requested || run.status === "cancelling") {
    return {
      status: "running",
      reason: "cancellation_in_progress",
      settled: progress.settled,
      total: progress.total,
    };
  }

  if (input.exhausted) {
    await fail({
      errorCode: "budget_exhausted",
      errorMessage: `The run stopped because its ${input.exhausted} budget was exhausted.`,
    });
    return {
      status: "failed",
      reason: `budget_exhausted:${input.exhausted}`,
      settled: progress.settled,
      total: progress.total,
    };
  }

  if (progress.failed > 0) {
    await fail({
      errorCode: "stage_failed",
      errorMessage: "A required stage failed after exhausting its attempts.",
    });
    return {
      status: "failed",
      reason: "stage_failed",
      settled: progress.settled,
      total: progress.total,
    };
  }

  if (progress.total > 0 && progress.settled === progress.total) {
    // M39: a mission that spans capabilities finishes on evidence for the
    // whole contract, not on its last stage saying "done".
    const gate = await missionGateFor(
      repository,
      input.identity,
      input.runId,
    ).catch(() => null);
    if (gate?.status === "failed") {
      await fail({
        errorCode: "mission_incomplete",
        errorMessage:
          `The mission is not complete: ${gate.missing.slice(0, 4).join(" ")}`.slice(
            0,
            900,
          ),
      });
      return {
        status: "failed",
        reason: "mission_incomplete",
        settled: progress.settled,
        total: progress.total,
      };
    }
    await reportRun(repository, input.runId, { outcome: "completed" });
    await repository.transitionRun(input.runId, "completed");
    // Learning happens where completion happens -- request, poll or
    // scheduler tick alike -- not only on the request path. Foundry trials
    // (negative priority) are the exception: memory one trial wrote would be
    // read by the next, and the comparison would no longer be controlled.
    if (!isFoundryRun(run))
      await learnFromRun({
        identity: input.identity,
        repository,
        runId: input.runId,
      }).catch(() => undefined);
    return {
      status: "completed",
      reason: "all_stages_settled",
      settled: progress.settled,
      total: progress.total,
    };
  }

  // An approval decided while its stage was still running would otherwise
  // leave the stage parked on nothing a person can decide.
  if (progress.waitingHuman > 0) {
    const released = await repository
      .releaseDecidedApprovalWaits(input.runId)
      .catch(() => 0);
    if (released > 0)
      return {
        status: "running",
        reason: "approval_already_decided",
        settled: progress.settled,
        total: progress.total,
      };
  }

  // M40: only a person makes the run "waiting for approval". A run parked
  // on CI, a deployment, an event or the clock is still running; it simply
  // has nothing claimable until its wait ends.
  if (progress.waitingHuman > 0) {
    if (run.status !== "waiting_for_approval") {
      await repository
        .transitionRun(input.runId, "waiting_for_approval")
        .catch(() => undefined);
    }
    return {
      status: "waiting_for_approval",
      reason: "stage_waiting",
      settled: progress.settled,
      total: progress.total,
    };
  }

  return {
    status: "running",
    reason:
      progress.waiting > 0
        ? "waiting_external"
        : progress.blockedFuture > 0
          ? "retry_scheduled"
          : "work_remaining",
    settled: progress.settled,
    total: progress.total,
  };
}

/**
 * Memory Compiler V2 and skill outcome for a completed run.
 *
 * Candidates come from what the run recorded (checkpoint state, stage
 * verdicts), and only a fully verified run promotes anything; an unverified
 * one stays in its own working memory.
 */
async function learnFromRun(input: {
  identity: RuntimeIdentity;
  repository: RuntimeRepository;
  runId: string;
}) {
  const snapshot = await input.repository.getSnapshot(input.runId);
  const verdicts = snapshot.stages
    .map((stage) => stage.verifier_status)
    .filter((status): status is string => typeof status === "string");
  const answer =
    [...snapshot.messages]
      .reverse()
      .find(
        (message) =>
          message.role === "assistant" && !isRunReport(message.content),
      )?.content ?? "";
  const checkpoint = await input.repository.loadLatestCheckpoint(input.runId);
  const memory = new MemoryOS(input.identity.userId);
  const committed = await memory
    .commit({
      organizationId: input.identity.organizationId,
      workspaceId: input.identity.workspaceId,
      sessionId: snapshot.run.sessionId,
      runId: input.runId,
      armId: snapshot.run.armId ?? "general",
      objective: snapshot.run.objective,
      answer,
      verdicts,
      state: (checkpoint?.state ?? {}) as Record<string, unknown>,
    })
    .catch(() => null);
  const verified = committed?.verified ?? false;
  const promoted = committed?.promoted ?? 0;
  const candidates = committed?.candidates ?? 0;
  await new SkillRepository(input.identity.userId)
    .recordOutcome(input.runId, verified ? "success" : "failure")
    .catch(() => undefined);
  await input.repository
    .appendEvent({
      runId: input.runId,
      type: "memory.compiled",
      summary: verified
        ? `Remembered ${promoted} verified item(s) from this run`
        : "Nothing promoted: the run was not verified",
      data: {
        candidates,
        promoted,
        verified,
        entitiesIndexed: committed?.entitiesIndexed ?? 0,
      },
      visibility: "user",
    })
    .catch(() => undefined);
}

/** Foundry trials run below product priority; see migration 012. */
function isFoundryRun(run: object) {
  return Number((run as { priority?: unknown }).priority ?? 0) < 0;
}

function isSettledRun(status: string) {
  return (
    status === "completed" || status === "failed" || status === "cancelled"
  );
}

/**
 * Settle a run, then tell the people and automations that care: the
 * automation that started it records its result and notifies per its
 * policy; a run someone started fires run-completed automations; a run
 * stopped by its budget notifies its requester. Best effort -- the run's
 * own state is already settled when these run.
 */
export async function finalizeRun(input: {
  identity: RuntimeIdentity;
  runId: string;
  exhausted?: string | null;
}): Promise<RunCompletion> {
  const completion = await finalizeRunCore(input).catch((error: unknown) => {
    // Another worker settled the run between this one's read and its write.
    // What it wrote stands; the second look finds it.
    if (error instanceof Error && error.message === "run_transition_conflict")
      return finalizeRunCore(input);
    throw error;
  });
  // A run that is over has no use for its workspace, and a stopped one
  // keeps an ~850 MB snapshot for a week (coding/release.ts).
  if (isSettledRun(completion.status))
    await import("../coding/release")
      .then((release) => release.releaseRunWorkspace(input.runId))
      .catch(() => undefined);
  if (
    completion.reason === "already_settled" ||
    (completion.status !== "completed" && completion.status !== "failed")
  )
    return completion;
  try {
    const { queryAs } = await import("../db/client");
    const rows = await queryAs<{
      automation_id: string | null;
      objective: string;
      priority: number;
    }>(
      input.identity.userId,
      "select automation_id, objective, priority from osirus.runs where id = $1::uuid",
      [input.runId],
    );
    const run = rows[0];
    // Foundry trials notify nobody and trigger nothing.
    if (!run || isFoundryRun(run)) return completion;
    const { onRunSettled, notifyRunBlocked } =
      await import("../automations/store");
    await onRunSettled(input.identity, {
      id: input.runId,
      status: completion.status,
      automationId: run.automation_id,
      objective: run.objective,
    });
    if (completion.reason.startsWith("budget_exhausted") && !run.automation_id)
      await notifyRunBlocked(input.identity, {
        id: input.runId,
        reason: "it reached its budget",
        objective: run.objective,
      });
  } catch {
    // Notifications and triggers never change how the run settled.
  }
  // Usage accounting: one ledger row per metric for the settled run, from
  // what the runtime recorded. Best effort, like everything after settling.
  try {
    const { querySystem } = await import("../db/client");
    await querySystem(
      `insert into osirus.usage_ledger
         (organization_id, workspace_id, run_id, source_type, source_id,
          metric, quantity, unit)
       select r.organization_id, r.workspace_id, r.id, 'run', r.id::text,
              m.metric, m.quantity, m.unit
         from osirus.runs r
         cross join lateral (
           select 'model_calls' as metric, count(*)::numeric as quantity,
                  'calls' as unit
             from osirus.model_calls where run_id = r.id
           union all
           select 'input_tokens', coalesce(sum(input_tokens), 0), 'tokens'
             from osirus.model_calls where run_id = r.id
           union all
           select 'output_tokens', coalesce(sum(output_tokens), 0), 'tokens'
             from osirus.model_calls where run_id = r.id
           union all
           select 'cost_usd', coalesce(sum(estimated_cost_usd), 0), 'usd'
             from osirus.model_calls where run_id = r.id
           union all
           select 'tool_calls', count(*)::numeric, 'calls'
             from osirus.tool_calls where run_id = r.id
         ) m
        where r.id = $1::uuid
          and not exists (select 1 from osirus.usage_ledger u
                           where u.run_id = r.id and u.source_type = 'run')`,
      [input.runId],
    );
  } catch {
    // Accounting never changes how a run settled.
  }
  // Operational metrics for the Intelligence Plane (never content). Best
  // effort: the run is settled whatever happens here.
  try {
    const { captureProductExperience } =
      await import("../intelligence/experience/product");
    await captureProductExperience({
      identity: input.identity,
      runId: input.runId,
    });
  } catch {
    // The Foundry being unavailable must not touch a customer's run.
  }
  return completion;
}

/**
 * The mission gate for a run whose mission spans more than one capability,
 * or grew one while it ran. Single-capability runs keep their stage verdict.
 * Records the outcome on the mission.
 */
async function missionGateFor(
  repository: RuntimeRepository,
  identity: RuntimeIdentity,
  runId: string,
) {
  const { PgMissionStore, updateMission } = await import("./missions");
  const { assessMissionGate } = await import("../agent/mission");
  const { gateVerdicts } = await import("../arms/mission-runtime");
  const store = new PgMissionStore(identity.userId);
  const stored = await store.load(runId);
  if (!stored) return null;
  if (stored.state.nodes.length <= 1 && stored.state.switches.length === 0)
    return null;
  const gate = assessMissionGate(
    stored.state,
    gateVerdicts(await repository.stageVerdicts(runId)),
  );
  await updateMission(store, runId, (state) => ({
    ...state,
    outcome: gate.status,
  })).catch(() => null);
  return gate;
}
