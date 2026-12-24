import { runBudgetFor } from "./run-budget";
import { randomUUID } from "node:crypto";
import {
  architectComposition,
  composeWorkflow,
  missionFor,
} from "../arms/compose";
import { analyseTask } from "../arms/thinking";
import type { ArmId, RuntimeIdentity, TaskAnalysis } from "../arms/types";
import { freeRoleModels } from "../models/free";
import { UnoRouterProvider } from "../models/unorouter";
import type { ModelProvider } from "../models/provider";
import { GatewayProvider } from "../gateway/provider";
import {
  codeModeProviderOptions,
  type ResolvedCodeMode,
} from "../gateway/code-modes";
import { isGatewayRef } from "../gateway/providers";
import { unoRouterOnly } from "../env";
import { unpinnedProvider } from "./unpinned";
import { withRunOwnKeys } from "../byok/store";
import { recordingProvider } from "../models/recording";
import { resolveProductPolicy } from "../strategy/resolve";
import {
  architectureUnder,
  stampPolicy,
  type RuntimePolicy,
} from "../strategy/runtime";
import { reportRun } from "../coding/report-run";
import { abortLocalRun, registerRunController } from "./cancellation";
import { abortReason, isPauseAbort } from "./pause";
import { persistGraph, setBudget } from "./dispatch";
import { runFailureMessage, runtimeErrorCode } from "./errors";
import { RuntimeRepository } from "./repository";
import { capabilitiesFor, routeObjective, type RoutingMode } from "./router-v2";
import { isTerminalRunStatus } from "./state-machine";
import type { Capability, RuntimePacket } from "./types";
import { driveSlices, finalizeRun } from "./worker";
import { forUser } from "../billing/enforce";

/** Longest a model classification may hold up the route. */
const ROUTING_BUDGET_MS = 6_000;

export type { RuntimeIdentity };

export type PreparedRun = {
  runId: string;
  sessionId: string;
  created: boolean;
};

export type RuntimeEmit = (packet: RuntimePacket) => void | Promise<void>;

/**
 * How long this request will spend executing before it yields.
 *
 * The route is configured for 300s. Stopping well short of that is the point:
 * the run is durable, so a request that returns with work outstanding costs
 * nothing, while a request killed mid-write costs a stage its lease and a
 * worker its result. Mutable for tests only.
 */
export const REQUEST_SLICE = { budgetMs: 240_000 };

/**
 * Why a request's calls were ended at its deadline: its time is up, not the
 * work's. The arm reads it as a slice deadline (base.ts SLICE_DEADLINES).
 */
export const REQUEST_BUDGET = "request_budget";

/** Ceilings written at run creation, enforced by osirus.consume_budget. */
export { DEFAULT_RUN_BUDGET } from "./run-budget";

function complexityFor(objective: string): "low" | "medium" | "high" {
  if (objective.length > 4000) return "high";
  if (objective.length > 800) return "medium";
  return "low";
}

export async function prepareRuntimeRun(input: {
  identity: RuntimeIdentity;
  objective: string;
  requestId: string;
  capabilities: Capability[];
  sessionId?: string | null;
  regenerate?: boolean;
  /** User-selected working mode; persisted on the run, biases routing. */
  mode?: RoutingMode;
  /** Product surface. Only coding may carry a repository selection. */
  surface?: "ai" | "agent" | "bot" | "coding" | "work";
  coding?: {
    repository: string;
    branch: string;
    effort: string;
    model?: string;
    effortChosen?: boolean;
    permission?: "ask" | "accept-edits" | "autonomous";
  };
  pinnedModel?: string;
  /** Code's mode (code-modes.ts): each role on its own models. */
  codeMode?: ResolvedCodeMode;
  autonomy?: "task" | "ask";
}): Promise<PreparedRun> {
  const repository = new RuntimeRepository(input.identity.userId);
  const existing = await repository.findRunByRequestId(
    input.identity.workspaceId,
    input.requestId,
  );
  if (existing) {
    return {
      runId: existing.id,
      sessionId: existing.session_id,
      created: false,
    };
  }

  let sessionId = input.sessionId ?? null;
  if (sessionId) {
    sessionId = await repository.resolveSession(
      sessionId,
      input.identity.workspaceId,
    );
    if (!sessionId) throw new Error("session_not_accessible");
    const existing = await repository.getSessionState(
      sessionId,
      input.identity.workspaceId,
    );
    const want = input.surface ?? "agent";
    if (existing.surface && existing.surface !== want) {
      throw new Error("session_surface_mismatch");
    }
  } else {
    sessionId = await repository.createSession({
      organizationId: input.identity.organizationId,
      workspaceId: input.identity.workspaceId,
      title: input.objective.slice(0, 120),
      surface: input.surface ?? "agent",
    });
  }

  const [primaryCapability, ...secondaryCapabilities] = input.capabilities;
  const created = await repository.createRun({
    organizationId: input.identity.organizationId,
    workspaceId: input.identity.workspaceId,
    sessionId,
    objective: input.objective,
    primaryCapability: primaryCapability ?? "general",
    secondaryCapabilities,
    complexity: complexityFor(input.objective),
    requestId: input.requestId,
    // "auto" is the default rather than a choice; only a deliberate
    // selection is written down.
    mode: input.mode && input.mode !== "auto" ? input.mode : undefined,
    surface: input.surface,
    coding: input.surface === "coding" ? input.coding : undefined,
    pinnedModel: input.pinnedModel,
    codeMode: input.codeMode,
    autonomy: input.surface === "agent" ? input.autonomy : undefined,
  });

  if (created.created && !input.regenerate) {
    await repository.createMessage({
      organizationId: input.identity.organizationId,
      workspaceId: input.identity.workspaceId,
      sessionId,
      runId: created.run.id,
      role: "user",
      content: input.objective,
      metadata: { requestId: input.requestId },
    });
  }

  return {
    runId: created.run.id,
    sessionId,
    created: created.created,
  };
}

async function cancellationWatcher(
  repository: RuntimeRepository,
  runId: string,
  controller: AbortController,
) {
  while (!controller.signal.aborted) {
    await sleep(900, controller.signal);
    if (controller.signal.aborted) return;
    try {
      if (await repository.isCancellationRequested(runId)) {
        controller.abort(new Error("cancel_requested"));
        return;
      }
      if (await repository.isPaused(runId)) {
        controller.abort(new Error("pause_requested"));
        return;
      }
    } catch {
      // A transient poll failure must not terminate the model call.
    }
  }
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/** A plan, with the person's own keys when the run is pinned to one. */
export function planRuntimeRun(input: Parameters<typeof planRun>[0]) {
  return withRunOwnKeys(input.identity, input.pinnedModel, () =>
    planRun(input),
  );
}

/**
 * Route the objective, build the graph it implies, and write both down.
 *
 * Separated from execution because it happens exactly once per run, while the
 * slice loop may run many times across many requests and scheduler ticks.
 */
async function planRun(input: {
  identity: RuntimeIdentity;
  runId: string;
  objective: string;
  emit?: RuntimeEmit;
  correlationId?: string;
  signal?: AbortSignal;
  /**
   * The strategy to run under. Foundry trials pass theirs; product runs get
   * the product champion (or a canary) resolved here.
   */
  policy?: RuntimePolicy;
  /**
   * Foundry trials only: the composition the task is defined by, so both
   * sides of a comparison run the same arms and routing costs no model call.
   */
  composition?: ArmId[];
  /** Foundry trials only: the fixture and hidden checks, server-written. */
  stageInput?: Record<string, unknown>;
  /** Files sent with the objective; their excerpts are retrieved per stage. */
  attachments?: Array<{ id: string; kind: string }>;
  /** User-selected working mode; biases the routing decision. */
  mode?: RoutingMode;
  /** User-selected UNOROUTER id. No fallback to another model. */
  pinnedModel?: string;
  /** The platform picked pinnedModel: calls route around failing models. */
  modelAuto?: boolean;
  /**
   * Code's mode (code-modes.ts): every stage carries it. Planning asks for
   * the task analysis (THINKING): pinnedModel first, the mode's other
   * planners next (Ultra: Fable, then GPT-6.2 Astra).
   */
  codeMode?: ResolvedCodeMode;
}) {
  const repository = new RuntimeRepository(input.identity.userId);
  const baseProvider: ModelProvider = input.pinnedModel
    ? isGatewayRef(input.pinnedModel) || unoRouterOnly()
      ? new GatewayProvider({
          ref: input.pinnedModel,
          ...codeModeProviderOptions(input.pinnedModel, input.codeMode),
          autoFallback: true,
          ...(input.modelAuto ? { routeByHealth: true } : {}),
        })
      : new UnoRouterProvider({
          model: input.pinnedModel,
          fallback: false,
          priority: "P0",
        })
    : input.policy?.model
      ? new UnoRouterProvider({
          model: input.policy.model,
          // M48: a model per role, from the free-model allowlist only.
          roleModels: freeRoleModels(input.policy.genome.modelUse?.roles),
          maxRateLimitWaitSeconds: 60,
          // M49: a strategy trial (Foundry / RSI) is P4 -- it yields free
          // model capacity to user requests.
          priority: "P4",
        })
      : unpinnedProvider();
  // Billing: a user's own run spends their 5-hour/weekly budget.
  const provider = input.policy?.model
    ? baseProvider
    : forUser(baseProvider, input.identity.userId);

  const activity = async (
    type: string,
    summary: string,
    data: Record<string, unknown> = {},
    visibility: "user" | "internal" = "user",
  ) => {
    const event = await repository.appendEvent({
      runId: input.runId,
      stageId: null,
      type,
      visibility,
      summary,
      data,
      correlationId: input.correlationId ?? input.runId,
    });
    await input.emit?.({ kind: "event", event });
    return event;
  };

  await repository.transitionRun(input.runId, "planning");
  await activity("planning", "Planning");

  // Escalation to a structured analysis is the router's decision, not this
  // function's. Passing the classifier in means an unconfigured provider
  // degrades to the heuristic route instead of failing the run.
  const fixed = input.composition?.length ? input.composition : null;
  const decision = fixed
    ? {
        ...(await routeObjective(input.objective)),
        primary: fixed[0]!,
        composition: fixed,
        capabilities: capabilitiesFor(fixed),
        reason: "Composition fixed by the evaluation task.",
      }
    : await routeObjective(input.objective, {
        mode: input.mode,
        classify: (objective) =>
          analyseTask({
            provider: recordingProvider(provider, repository, {
              organizationId: input.identity.organizationId,
              workspaceId: input.identity.workspaceId,
              runId: input.runId,
              stageId: null,
              purpose: "routing",
            }),
            requestId: `${input.runId}:routing`,
            objective,
            // Routing is worth a few seconds, not a reasoning model's
            // minute: past the budget the heuristic route is used.
            signal: AbortSignal.any([
              AbortSignal.timeout(ROUTING_BUDGET_MS),
              ...(input.signal ? [input.signal] : []),
            ]),
          }),
      });

  // Tabular or structured data goes to the math/data arm first, which can
  // compute over it; everything else keeps the route the objective chose.
  const data = (input.attachments ?? []).some(
    (attachment) => attachment.kind === "csv" || attachment.kind === "json",
  );
  if (data && !fixed && !decision.composition.includes("math_science")) {
    decision.composition = [
      "math_science" as ArmId,
      ...decision.composition,
    ].slice(0, 4);
    decision.primary = "math_science";
    decision.reason = `${decision.reason} Attached data routed to the math/data arm.`;
  }

  // The policy is resolved before the graph is composed (M46), so a
  // strategy's architecture can change the graph's shape, not only what
  // happens inside a stage. The default architecture leaves it unchanged.
  const policy =
    input.policy ??
    (await resolveProductPolicy({
      armId: decision.primary,
      runId: input.runId,
    }));
  const architecture = architectureUnder(policy);
  const architected = architectComposition(decision.composition, architecture);
  if (architected.join(",") !== decision.composition.join(",")) {
    decision.composition = architected;
    decision.reason = `${decision.reason} Architecture ${JSON.stringify(policy.genome.architecture)} reordered the capabilities.`;
  }

  const composed = composeWorkflow({
    objective: input.objective,
    composition: decision.composition,
    analysis: decision.analysis,
    architecture,
  });

  await repository.setRunPlan({
    runId: input.runId,
    armId: decision.primary,
    acceptanceContract: {
      ...composed.contract,
      routing: {
        composition: decision.composition,
        confidence: decision.confidence,
        escalated: decision.escalated,
        reason: decision.reason,
      },
    },
  });

  stampPolicy(composed.graph.nodes, policy);
  if (input.stageInput)
    for (const node of composed.graph.nodes)
      node.input = { ...node.input, ...input.stageInput };
  if (input.pinnedModel)
    for (const node of composed.graph.nodes)
      node.input = {
        ...node.input,
        pinnedModel: input.pinnedModel,
        ...(input.modelAuto ? { modelAuto: true } : {}),
        // Every stage, resumed ones included, keeps the run's mode.
        ...(input.codeMode ? { codeMode: input.codeMode } : {}),
      };
  if (input.attachments?.length)
    for (const node of composed.graph.nodes)
      node.input = {
        ...node.input,
        attachmentIds: input.attachments.map((attachment) => attachment.id),
      };

  const stageIds = await persistGraph({
    runId: input.runId,
    graph: composed.graph,
  });

  // One mission state for the whole run, whichever capabilities it spans.
  // Missing (a database without migration 017) degrades to per-stage state.
  const { PgMissionStore } = await import("./missions");
  await new PgMissionStore(input.identity.userId)
    .create(
      input.runId,
      missionFor({
        objective: input.objective,
        composition: decision.composition,
        contract: composed.contract,
        analysis: decision.analysis,
      }),
    )
    .catch(() => false);

  // Coding runs get ceilings by their effort (run-budget.ts).
  const stored = await repository.getRunInput(input.runId).catch(() => null);
  await setBudget({
    runId: input.runId,
    scope: "run",
    ...runBudgetFor(stored),
  });

  await activity("capability.selected", "Selected capabilities", {
    armId: decision.primary,
    composition: decision.composition,
    capabilities: decision.capabilities,
    confidence: decision.confidence,
    escalated: decision.escalated,
    reason: decision.reason,
  });

  await activity(
    "strategy.selected",
    `Strategy ${policy.label}`,
    {
      strategyVersionId: policy.strategyVersionId,
      label: policy.label,
      assignment: policy.assignment,
      model: policy.model ?? null,
    },
    "internal",
  );

  await activity("plan.persisted", "Planned the run", {
    stages: composed.graph.nodes.map((node) => ({
      key: node.key,
      name: node.name,
      armId: node.input.armId,
      dependsOn: node.dependsOn,
    })),
    successCriteria: composed.contract.successCriteria,
    requiredEvidence: composed.contract.requiredEvidence,
  });

  if (decision.analysis) {
    await recordAnalysisArtifact({
      repository,
      identity: input.identity,
      runId: input.runId,
      analysis: decision.analysis,
    });
  }

  await repository.transitionRun(input.runId, "queued");
  return { decision, composed, stageIds };
}

async function recordAnalysisArtifact(input: {
  repository: RuntimeRepository;
  identity: RuntimeIdentity;
  runId: string;
  analysis: TaskAnalysis;
}) {
  await input.repository
    .createArtifact({
      organizationId: input.identity.organizationId,
      workspaceId: input.identity.workspaceId,
      runId: input.runId,
      kind: "task_analysis",
      title: "Task analysis",
      contentType: "application/json",
      // Conclusions only. The analysis schema has no field for reasoning, so
      // there is nothing private to strip here -- and nothing may be added.
      content: input.analysis as unknown as Record<string, unknown>,
      provenance: { producedBy: "ThinkingArm", modelRole: "THINKING" },
    })
    .catch(() => undefined);
}

/**
 * Drive a run from an HTTP request.
 *
 * The request owns the run only for as long as it is alive. It plans, then
 * claims and executes stages until the work is gone or the deadline nears,
 * then returns. Whatever is left is claimable by the next request, the client
 * poll, or the scheduler -- the run does not depend on this function finishing.
 */
export async function executeRuntimeRun(input: {
  identity: RuntimeIdentity;
  runId: string;
  sessionId: string;
  objective: string;
  capabilities: Capability[];
  emit: RuntimeEmit;
  correlationId?: string;
  attachments?: Array<{ id: string; kind: string }>;
  mode?: RoutingMode;
  pinnedModel?: string;
  modelAuto?: boolean;
  codeMode?: ResolvedCodeMode;
}) {
  const repository = new RuntimeRepository(input.identity.userId);
  const controller = new AbortController();
  const unregister = registerRunController(input.runId, controller);
  const watcher = cancellationWatcher(repository, input.runId, controller);
  const deadlineAt = Date.now() + REQUEST_SLICE.budgetMs;
  // The loop yields between steps before the deadline; a model or tool call
  // still in flight at it is ended here. Live 2026-12-07 one outlasted the
  // slice, the platform ended the function at 300 s with nothing
  // checkpointed, and the stage started over from its first step five
  // minutes later, when its lease ran out.
  const budget = setTimeout(
    () => controller.abort(new Error(REQUEST_BUDGET)),
    REQUEST_SLICE.budgetMs,
  );
  const budgetSpent = () => abortReason(controller.signal) === REQUEST_BUDGET;

  const activity = async (
    type: string,
    summary: string,
    data: Record<string, unknown> = {},
    visibility: "user" | "internal" = "user",
  ) => {
    const event = await repository.appendEvent({
      runId: input.runId,
      stageId: null,
      type,
      visibility,
      summary,
      data,
      correlationId: input.correlationId ?? input.runId,
    });
    await input.emit({ kind: "event", event });
    return event;
  };

  try {
    await input.emit({
      kind: "started",
      runId: input.runId,
      sessionId: input.sessionId,
    });

    await planRuntimeRun({
      identity: input.identity,
      runId: input.runId,
      objective: input.objective,
      emit: input.emit,
      correlationId: input.correlationId,
      attachments: input.attachments,
      mode: input.mode,
      pinnedModel: input.pinnedModel,
      modelAuto: input.modelAuto,
      codeMode: input.codeMode,
      signal: controller.signal,
    });

    await repository.transitionRun(input.runId, "running");

    const slice = await driveSlices({
      runId: input.runId,
      workerId: `request:${randomUUID()}`,
      deadlineAt,
      signal: controller.signal,
      identity: input.identity,
      emit: input.emit,
      correlationId: input.correlationId,
    });

    if (
      controller.signal.aborted &&
      !isPauseAbort(controller.signal) &&
      !budgetSpent()
    ) {
      throw controller.signal.reason;
    }

    const completion = await finalizeRun({
      identity: input.identity,
      runId: input.runId,
      exhausted: slice.exhausted,
    });

    if (completion.status === "completed") {
      await activity("completed", "Completed", {
        stages: completion.total,
      });
    } else if (completion.status === "failed") {
      await activity("failed", "Failed", { reason: completion.reason });
    } else {
      // Honest reporting: the run is still going, this request is not.
      await activity(
        "slice.yielded",
        completion.status === "waiting_for_approval"
          ? "Waiting for approval"
          : "Continuing in the background",
        {
          reason: completion.reason,
          settled: completion.settled,
          total: completion.total,
        },
        "internal",
      );
    }

    const snapshot = await repository.getSnapshot(input.runId);
    await input.emit({ kind: "snapshot", snapshot });
    await input.emit({
      kind: "done",
      runId: input.runId,
      status: snapshot.run.status,
    });
  } catch (error) {
    const current = await repository.getRun(input.runId);
    const paused =
      isPauseAbort(controller.signal) ||
      abortReason(controller.signal) === "pause_requested";
    // The request's time ran out: the run is neither cancelled nor failed,
    // the next slice continues it.
    const spent = budgetSpent();
    const cancelled =
      !paused &&
      ((controller.signal.aborted && !spent) ||
        current?.cancel_requested ||
        current?.status === "cancelling");

    const latest = await repository.getRun(input.runId).catch(() => null);
    if (
      (paused || (spent && !cancelled)) &&
      latest &&
      !isTerminalRunStatus(latest.status)
    ) {
      const snapshot = await repository.getSnapshot(input.runId);
      await input.emit({ kind: "snapshot", snapshot });
      await input.emit({
        kind: "done",
        runId: input.runId,
        status: snapshot.run.status,
      });
    } else if (latest && !isTerminalRunStatus(latest.status)) {
      if (cancelled) {
        if (latest.status !== "cancelling") {
          await repository
            .requestCancellation(input.runId)
            .catch(() => undefined);
        }
        await reportRun(repository, input.runId, { outcome: "cancelled" });
        await repository
          .transitionRun(input.runId, "cancelled")
          .catch(() => undefined);
        await activity("cancelled", "Cancelled").catch(() => undefined);
        await input.emit({
          kind: "done",
          runId: input.runId,
          status: "cancelled",
        });
      } else {
        const failure = {
          errorCode: runtimeErrorCode(error),
          errorMessage: runFailureMessage(error, input.pinnedModel),
        };
        await reportRun(repository, input.runId, {
          outcome: "failed",
          ...failure,
        });
        await repository
          .transitionRun(input.runId, "failed", failure)
          .catch(() => undefined);
        await activity("failed", "Failed").catch(() => undefined);
        await input.emit({
          kind: "error",
          runId: input.runId,
          message: runFailureMessage(error, input.pinnedModel),
        });
      }
    }
  } finally {
    clearTimeout(budget);
    controller.abort(new Error("runtime_finished"));
    unregister();
    abortLocalRun(input.runId, "runtime_finished");
    await watcher;
  }
}
