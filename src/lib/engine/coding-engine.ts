import { env } from "@/lib/env";
import type { Toolbox } from "../agent/toolbox";
import type { ArmId, ArmStageContext, StageOutcome } from "../arms/types";
import type { DiscoveredCommand } from "../coding/commands";
import type { WorkspaceSession } from "../coding/session";
import type { ModelProvider, ModelRole } from "../models/provider";
import type { CodingGrantTarget } from "../product/surfaces";
import type {
  ToolContext,
  ToolDefinition,
  ToolPolicy,
} from "../tools/registry";
import type { EngineAction } from "./config";
import type {
  ApprovalVerdict,
  DeliveryResult,
  EngineOutcome,
  EngineState,
} from "./driver";
import type { EngineStep } from "./steps";

// Osirus Code on the agent engine (engine/flag.ts says for whom). The
// engine works in the run's sandbox and calls models through the relay with
// a grant for this run; Osirus stays in charge of everything a person
// decides or sees: the permission switch becomes the engine's rules, every
// call it asks about goes through Osirus's approvals (the same card, the
// same fingerprint), its work shows as the run's steps, the person's notes
// reach it while it works, and Osirus opens the pull request. A run the
// engine cannot take continues on the agent loop, where it always ran.

/** A grant covers a long run; the engine gets a fresh one after 10 hours. */
const GRANT_HOURS = 12;
/** Room left in a slice to save the outcome after the engine yields. */
const SLICE_MARGIN_MS = 20_000;
/** A slice without a deadline still hands back now and then. */
const UNBOUNDED_SLICE_MS = 10 * 60 * 1000;
/** Unexpected errors in a row before the run moves to the loop. */
const MAX_ERRORS = 3;
const KEEPALIVE_MS = 15 * 60 * 1000;
/** Calls the engine asks about, as the workspace tools they amount to. */
const PROXIED = new Set([
  "workspace.run",
  "workspace.write",
  "workspace.replace",
]);

function publicUrl() {
  return (env.OSIRUS_PUBLIC_URL ?? "https://osirus-ai.com").replace(/\/+$/, "");
}

function relayHost() {
  return new URL(publicUrl()).hostname;
}

/**
 * The workspace a Code run opens for the engine: its port exposed and the
 * relay reachable. Null when the engine is not on for this person.
 */
export async function engineWorkspace(userId: string) {
  const { codeEngineWanted } = await import("./flag");
  if (!(await codeEngineWanted(userId))) return null;
  const { ENGINE_PORT } = await import("./config");
  return { port: ENGINE_PORT, allowHosts: [relayHost()] };
}

/**
 * The models the relay may use for this run's role, in order. Only models
 * the relay can call itself: a person's own key answers in its own path.
 */
export async function relayChain(provider: ModelProvider, role: ModelRole) {
  const { isOwnProviderId, parseModelRef, providerById } =
    await import("@/lib/gateway/providers");
  const refs = provider.modelChain
    ? await provider.modelChain(role).catch(() => [] as string[])
    : [provider.modelId(role)];
  return [...new Set(refs)]
    .filter((ref) => {
      const parsed = parseModelRef(ref);
      return Boolean(
        parsed &&
        !isOwnProviderId(parsed.provider) &&
        providerById(parsed.provider),
      );
    })
    .slice(0, 16);
}

function firstLine(text: string, max: number) {
  const line =
    text
      .split("\n")
      .map((item) => item.trim())
      .find(Boolean) ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** The pull request's title: the task in a line. */
export function deliveryTitle(objective: string) {
  return firstLine(objective, 120) || "Änderungen von Osirus Code";
}

/** A new branch per run, never the default one (delivery.ts checks it). */
export function deliveryBranch(objective: string, runId: string) {
  const slug = objective
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  const id = runId
    .replace(/[^a-z0-9]/gi, "")
    .slice(0, 8)
    .toLowerCase();
  return `osirus/${slug || "aenderungen"}-${id}`;
}

/** Files commands change on their own (installs, resolves): not work. */
const INCIDENTAL =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|go\.sum)$/;

/** The files a workspace diff changes: tracked ones and new ones. */
export function changedFiles(diff: string) {
  const files = new Set<string>();
  const marker = diff.lastIndexOf("\n# Untracked files\n");
  const patch = marker >= 0 ? diff.slice(0, marker) : diff;
  for (const match of patch.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm))
    files.add(match[2]!);
  if (marker >= 0)
    for (const line of diff.slice(marker).split("\n"))
      if (line.startsWith("+ ")) files.add(line.slice(2).trim());
  return [...files];
}

/**
 * Whether a run's changes are work to deliver. A file the engine changed by
 * command counts too (a deleted file, a generated one); a lock file an
 * install touched alone does not.
 */
export function deliverable(diff: string, edits: number) {
  const files = changedFiles(diff);
  return (
    files.some((file) => !INCIDENTAL.test(file)) ||
    (edits > 0 && files.length > 0)
  );
}

function pullRequestUrl(data: unknown) {
  const pr = (data as { pullRequest?: { url?: unknown } } | null)?.pullRequest;
  return typeof pr?.url === "string" ? pr.url : null;
}

type Dialogue = Array<{ role: string; content: string }>;

/** The first message the engine gets: the task and what Osirus knows. */
export function engineTask(input: {
  objective: string;
  repository: string | null;
  branch: string | null;
  commands: DiscoveredCommand[];
  dialogue: Dialogue;
  delivers: boolean;
}) {
  const lines = [`Aufgabe:\n${input.objective.trim()}`];
  lines.push(
    input.repository
      ? `Repository: ${input.repository}${input.branch ? ` (Branch ${input.branch})` : ""}, ausgecheckt im aktuellen Ordner.`
      : "Das Projekt liegt im aktuellen Ordner.",
  );
  if (input.commands.length)
    lines.push(
      [
        "Befehle dieses Repositorys:",
        ...input.commands
          .slice(0, 12)
          .map(
            (command) =>
              `- ${command.phase}: ${[command.cmd, ...command.args].join(" ")}`,
          ),
      ].join("\n"),
    );
  const earlier = input.dialogue
    .filter(
      (message) =>
        (message.role === "user" || message.role === "assistant") &&
        message.content.trim() &&
        message.content.trim() !== input.objective.trim(),
    )
    .slice(-6);
  if (earlier.length) {
    let room = 6_000;
    const shown: string[] = [];
    for (const message of [...earlier].reverse()) {
      const text = message.content.trim().slice(0, 1_200);
      if (text.length > room) break;
      room -= text.length;
      shown.unshift(
        `${message.role === "user" ? "Person" : "Osirus"}: ${text}`,
      );
    }
    if (shown.length)
      lines.push(
        ["Bisheriger Verlauf dieser Unterhaltung:", ...shown].join("\n"),
      );
  }
  lines.push(
    input.delivers
      ? "Wenn du fertig bist, öffnet Osirus aus deinen Änderungen einen Pull Request auf einem neuen Branch. Committe und pushe nicht selbst."
      : "Committe und pushe nicht.",
  );
  return lines.join("\n\n");
}

/**
 * Osirus's answer to one call the engine asks about, from what the
 * ToolRegistry threw: waiting for a person, turned down (with what the
 * person wrote) or not allowed here. Null for any other error.
 */
export function verdictOf(error: unknown): ApprovalVerdict | null {
  if (!(error instanceof Error)) return null;
  if (error.name === "ToolApprovalRequired") return "pending";
  if (error.name !== "ToolPermissionError") return null;
  const toolId = (error as { toolId?: unknown }).toolId;
  const reason =
    (typeof toolId === "string"
      ? error.message.split(`tool_permission_denied:${toolId}:`)[1]
      : undefined) ?? "denied";
  if (reason.startsWith("approval_rejected")) {
    const adjustment = reason
      .slice("approval_rejected".length)
      .replace(/^:/, "")
      .trim();
    return { rejected: adjustment || null };
  }
  return { denied: reason };
}

async function engineOff(
  context: ArmStageContext,
  session: WorkspaceSession,
  state: EngineState | null,
  reason: string,
) {
  context.state.engineOff = reason.slice(0, 200);
  await context.runtime
    .activity(
      "engine.fallback",
      "Code arbeitet in diesem Lauf mit dem Agenten-Loop weiter",
      { reason: reason.slice(0, 200) },
      "internal",
    )
    .catch(() => undefined);
  if (state?.root) {
    const { stopEngine } = await import("./host");
    await stopEngine(session.workspace.handle, state.root);
  }
  return null;
}

/**
 * The answer stage of a Code run on the engine: one slice of it. Null when
 * the engine is not on for this person or cannot take this run; the caller
 * then answers on the loop.
 */
export async function codeEngineAnswer(input: {
  context: ArmStageContext;
  armId: ArmId;
  role: ModelRole;
  session: WorkspaceSession;
  toolbox: Toolbox;
  grant: CodingGrantTarget | null;
}): Promise<StageOutcome | null> {
  const { context, armId, role, session, toolbox, grant } = input;
  const { runtime, work, identity, signal } = context;
  if (context.state.engineOff) return null;
  const { codeEngineWanted } = await import("./flag");
  if (!(await codeEngineWanted(identity.userId).catch(() => false)))
    return null;
  const { ENGINE_PORT, engineConfig, relayBaseUrl } = await import("./config");
  const handle = session.workspace.handle;
  // A workspace opened before the engine was on has no port for it.
  if (!handle.previewUrl(ENGINE_PORT)) return null;

  const { driveEngine, newEngineState, readEngineState } =
    await import("./driver");
  const state = readEngineState(context.state.engine) ?? newEngineState();
  const chain = await relayChain(runtime.provider, role);
  if (!chain.length)
    return engineOff(context, session, state, "no_relay_models");

  const { mintRelayToken } = await import("./relay-token");
  const { startEngine } = await import("./host");
  const { workspaceTools } = await import("../coding/tools");
  const { databasePolicy, registryFor } = await import("../tools/runtime");
  const { needsApproval } = await import("../tools/registry");
  const { failureDetail, sliceDeadlineAbort } = await import("../arms/base");
  const { isPauseAbort } = await import("../runtime/pause");

  const toolContext: ToolContext = {
    runId: work.runId,
    stageId: work.stageId,
    armId,
    organizationId: identity.organizationId,
    workspaceId: identity.workspaceId,
    signal,
  };
  // The workspace tools the engine's calls amount to, for the policy and
  // the approvals only: the engine makes the call itself once allowed.
  const proxies: ToolDefinition[] = workspaceTools(
    async () => session.workspace,
    () => session.commands,
  )
    .filter((tool) => PROXIED.has(tool.id))
    .map((tool) => ({ ...tool, run: async () => ({ allowed: true }) }));

  // Read afresh for each look at the rules (the driver looks every 5 s):
  // the person can switch the permission while the engine works, and the
  // engine's rules follow it within seconds.
  let policy: { at: number; evaluate: ToolPolicy } | null = null;
  const decide = async (toolId: string): Promise<EngineAction> => {
    const tool = proxies.find((candidate) => candidate.id === toolId);
    if (!tool) return "ask";
    if (!policy || Date.now() - policy.at > 2_000)
      policy = { at: Date.now(), evaluate: databasePolicy(identity.userId) };
    // A policy that cannot be read asks: never more permissive than that.
    return policy
      .evaluate({
        tool,
        context: toolContext,
        builtinRequiresApproval: needsApproval(tool),
      })
      .catch(() => "ask" as const);
  };

  const recordStep = async (step: EngineStep) => {
    await runtime.activity(
      "agent.step",
      step.summary,
      {
        armId,
        action: "USE_TOOL",
        toolId: step.toolId,
        outcome: step.outcome,
        evidenceRefs: [],
        ...(step.todos ? { todos: step.todos } : {}),
        ...failureDetail(step),
        ...(step.trace ? { trace: step.trace } : {}),
      },
      "user",
    );
  };

  const deliver = grant
    ? async (answer: string, edits: number): Promise<DeliveryResult> => {
        await session.refresh().catch(() => undefined);
        // Only work the engine did: a question answered, or an install
        // that touched a lock file, opens no pull request.
        if (!deliverable(session.record.diff ?? "", edits)) return "skipped";
        const title = deliveryTitle(work.objective);
        try {
          const result = await toolbox.registry.invoke({
            toolId: "git.deliver",
            rawInput: {
              branch: deliveryBranch(work.objective, work.runId),
              commitMessage: title,
              title,
              body: answer.slice(0, 10_000),
            },
            context: toolContext,
          });
          if (!result.ok)
            return {
              failed: (result.error ?? "unbekannter Fehler").slice(0, 300),
            };
          const url = pullRequestUrl(result.data);
          await recordStep({
            partId: "delivery",
            toolId: "git.deliver",
            outcome: "ok",
            latencyMs: result.latencyMs,
            summary: url
              ? `Pull Request geöffnet: ${url}`
              : "Pull Request geöffnet",
          });
          return { delivered: url };
        } catch (error) {
          const verdict = verdictOf(error);
          if (verdict === "pending") {
            if (!context.state.engineDeliveryAsked) {
              context.state.engineDeliveryAsked = true;
              await recordStep({
                partId: "delivery-approval",
                toolId: "git.deliver",
                outcome: "waiting",
                latencyMs: 0,
                summary: "Wartet auf deine Freigabe: Pull Request öffnen",
              });
            }
            return "waiting";
          }
          if (verdict && typeof verdict === "object" && "rejected" in verdict)
            return { failed: "Die Freigabe wurde abgelehnt." };
          if (verdict && typeof verdict === "object" && "denied" in verdict)
            return { failed: "In diesem Arbeitsbereich nicht erlaubt." };
          return {
            failed: (error instanceof Error
              ? error.message
              : String(error)
            ).slice(0, 300),
          };
        }
      }
    : undefined;

  const dialogue = await runtime.repository
    .getSessionMessages(work.sessionId)
    .catch(() => [] as Dialogue);
  const task = engineTask({
    objective: work.objective,
    repository: session.record.repository,
    branch: session.record.branch,
    commands: session.commands,
    dialogue,
    delivers: Boolean(grant),
  });
  const deadline = context.deadlineAt
    ? context.deadlineAt - SLICE_MARGIN_MS
    : Date.now() + UNBOUNDED_SLICE_MS;
  const isYield = (abort: AbortSignal) =>
    isPauseAbort(abort) || sliceDeadlineAbort(abort);

  let outcome: EngineOutcome;
  try {
    ({ outcome } = await driveEngine({
      state,
      title: deliveryTitle(work.objective),
      task,
      deadline,
      workUntil: context.workUntil,
      signal,
      isYield,
      deps: {
        start: ({ restart, password, attachOnly }) =>
          startEngine({
            handle,
            password,
            restart,
            attachOnly,
            root: state.root,
            allowHosts: [relayHost()],
            config: () =>
              engineConfig({
                relayBaseUrl: relayBaseUrl(publicUrl()),
                token: mintRelayToken({
                  runId: work.runId,
                  sessionId: work.sessionId ?? null,
                  stageId: work.stageId ?? null,
                  userId: identity.userId,
                  organizationId: identity.organizationId,
                  workspaceId: identity.workspaceId,
                  chain,
                  exp: Math.floor(Date.now() / 1000) + GRANT_HOURS * 3600,
                }),
              }),
          }),
        decide,
        approve: async (call) => {
          const registry = registryFor({
            repository: runtime.repository,
            actorId: identity.userId,
          });
          for (const tool of proxies) registry.register(tool);
          try {
            const result = await registry.invoke({
              toolId: call.toolId,
              rawInput: call.input,
              context: toolContext,
            });
            return result.ok
              ? "approved"
              : { denied: result.error ?? "tool_failed" };
          } catch (error) {
            const verdict = verdictOf(error);
            if (verdict) return verdict;
            throw error;
          }
        },
        deliver,
        notes: (after) => runtime.repository.userNotes(work.runId, after),
        step: recordStep,
        keepAlive: async () => {
          await handle.keepAlive?.(KEEPALIVE_MS);
        },
      },
    }));
  } catch (error) {
    context.state.engine = state;
    if (signal.aborted && isYield(signal))
      return { kind: "PROGRESS", output: { engine: true }, resume: {} };
    state.errors += 1;
    const reason = error instanceof Error ? error.message : String(error);
    if (state.errors >= MAX_ERRORS)
      return engineOff(context, session, state, `engine_error: ${reason}`);
    await runtime
      .activity(
        "engine.error",
        "Kurzer Fehler, Code macht weiter",
        {
          reason: reason.slice(0, 200),
        },
        "internal",
      )
      .catch(() => undefined);
    return { kind: "PROGRESS", output: { engine: true }, resume: {} };
  }

  state.errors = 0;
  context.state.engine = state;
  switch (outcome.kind) {
    case "progress":
      return {
        kind: "PROGRESS",
        output: { engine: true, steps: state.steps },
        resume: {},
      };
    case "waiting":
      return {
        kind: "WAITING",
        reason: "approval",
        output: { engine: true, steps: state.steps },
      };
    case "aborted":
      return {
        kind: "FAILED",
        failureClass: "aborted",
        error: "Der Lauf wurde gestoppt.",
        retryable: false,
      };
    case "unavailable":
      return engineOff(context, session, state, outcome.reason);
    case "complete": {
      const answer = outcome.answer;
      await runtime.emitDelta(answer);
      const assistantMessageId = await runtime.repository.createMessage({
        organizationId: identity.organizationId,
        workspaceId: identity.workspaceId,
        sessionId: work.sessionId,
        runId: work.runId,
        role: "assistant",
        content: answer,
        metadata: {
          modelRole: role,
          armId,
          agentLoop: true,
          engine: true,
          steps: state.steps,
        },
      });
      await runtime.activity("model.completed", "Antwort steht", {
        steps: state.steps,
        engine: true,
      });
      context.state.answer = answer;
      context.state.assistantMessageId = assistantMessageId;
      context.state.answers = [
        ...(Array.isArray(context.state.answers)
          ? (context.state.answers as string[])
          : []),
        answer,
      ];
      return {
        kind: "COMPLETE",
        output: {
          assistantMessageId,
          armId,
          modelRole: role,
          engine: true,
          steps: state.steps,
        },
      };
    }
  }
}
