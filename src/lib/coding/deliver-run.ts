import type { ArmId, ArmStageContext } from "../arms/types";
import type { AgentStep } from "../agent/loop";
import type { Toolbox } from "../agent/toolbox";
import type { ApprovalVerdict, DeliveryResult } from "../engine/driver";
import type { EngineStep } from "../engine/steps";
import type { Delivery } from "./delivery";
import { codingPermissionFromInput } from "./intent";
import { deliveryProblem, openPoints } from "./run-report";
import { readSelfCheck, selfCheck } from "./self-check";
import type { WorkspaceSession } from "./session";

// Osirus delivers a Code run's finished work itself: one pull request on a
// branch of its own, through the same tool, policy and approval as when the
// agent asks for it (delivery.ts). Both ways a run works end here, the
// engine (lib/engine) and, in an autonomous run, the agent loop.
//
// It can be cut at any point and done again: the commit, the push and the
// pull request each find what is already there.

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

/**
 * What an autonomous run is told on top: it decides, and asks only when a
 * wrong guess would make the work worthless.
 */
export const AUTONOMOUS_RULES = [
  "Arbeite selbstständig bis zum Ende. Naheliegende Entscheidungen triffst du selbst und nennst sie in der Zusammenfassung.",
  "Frage nur, wenn die Aufgabe wirklich mehrdeutig ist und eine falsche Annahme die Arbeit wertlos machen würde. Dann ändere noch nichts und stelle alle Fragen gesammelt in einer Nachricht.",
  "Wenn du fertig bist, lässt Osirus die Prüfungen dieses Repositorys laufen und gibt dir zurück, was nicht besteht.",
].join(" ");

/**
 * What an autonomous run hears when it asks for a go-ahead. Production
 * 2026-12-25: a run set to "Autonom" stood still for its own question, whose
 * text said that no approval was needed. Tools that need a person's word
 * still ask for it themselves.
 */
export const AUTONOMOUS_GO_AHEAD =
  "Die Person hat diesen Lauf auf autonom gestellt: Du brauchst keine Freigabe. Mach mit dem nächsten Schritt weiter. Geht etwas ohne die Person nicht, dann lass es weg und nenne es in der Zusammenfassung.";

/**
 * Whether the person lets this run work without asking, as set right now.
 * Throws when that cannot be read: taken for a no, the run would end without
 * its checks and its pull request, and nobody would know why.
 */
export async function runsAutonomously(context: ArmStageContext) {
  const input = await context.runtime.repository.getRunInput(
    context.work.runId,
  );
  return codingPermissionFromInput(input) === "autonomous";
}

/** One step of the run, as the person sees it. */
export async function recordRunStep(
  context: ArmStageContext,
  armId: ArmId,
  step: EngineStep,
) {
  const { failureDetail } = await import("../arms/base");
  await context.runtime.activity(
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
}

export function readDelivery(value: unknown): Delivery | null {
  const row = value as Partial<Delivery> | null | undefined;
  return row && typeof row.branch === "string" ? (row as Delivery) : null;
}

/** The pull request's text: what the agent says, and what is still open. */
function pullRequestBody(answer: string, open: string[]) {
  const points = open.length
    ? `\n\n**Noch offen**\n\n${open.map((point) => `- ${point}`).join("\n")}`
    : "";
  return `${answer.slice(0, 10_000 - points.length)}${points}`;
}

/**
 * Deliver what the run changed. `state.delivery` holds the pull request,
 * `state.deliveryProblem` why there is none. Throws when the slice ends
 * first; done again in the next one, it ends in the same pull request.
 */
export async function deliverRun(input: {
  context: ArmStageContext;
  armId: ArmId;
  session: WorkspaceSession;
  toolbox: Toolbox;
  answer: string;
  /** File changes the agent made. */
  edits: number;
  /** The work ended before the task did: a draft that says so. */
  unfinished?: boolean;
}): Promise<DeliveryResult> {
  const { context, armId, session, toolbox, answer, edits } = input;
  const { work, identity, signal, state } = context;
  await session.refresh().catch(() => undefined);
  // Only work the agent did: a question answered, or an install that
  // touched a lock file, opens no pull request.
  if (!deliverable(session.record.diff ?? "", edits)) return "skipped";
  // The agent delivered it itself and changed nothing since.
  const earlier = readDelivery(state.delivery);
  if (earlier?.files && earlier.files === (await session.workspace.filesId()))
    return { delivered: earlier.url };

  const open = openPoints({
    selfCheck: readSelfCheck(state.selfCheck),
    unfinished: Boolean(input.unfinished),
  });
  const title = deliveryTitle(work.objective);
  const failed = (reason: string): DeliveryResult => {
    state.deliveryProblem = reason.slice(0, 300);
    return { failed: reason.slice(0, 300) };
  };
  const endedMeanwhile = () => {
    if (signal.aborted)
      throw signal.reason instanceof Error
        ? signal.reason
        : new Error("aborted");
  };
  try {
    const result = await toolbox.registry.invoke({
      toolId: "git.deliver",
      rawInput: {
        branch: earlier?.branch ?? deliveryBranch(work.objective, work.runId),
        commitMessage: title,
        title,
        body: pullRequestBody(answer, open),
        ...(open.length ? { draft: true } : {}),
      },
      context: {
        runId: work.runId,
        stageId: work.stageId,
        armId,
        organizationId: identity.organizationId,
        workspaceId: identity.workspaceId,
        signal,
      },
    });
    if (!result.ok) {
      endedMeanwhile();
      return failed(result.error ?? "unbekannter Fehler");
    }
    const url = pullRequestUrl(result.data);
    delete state.deliveryProblem;
    await recordRunStep(context, armId, {
      partId: "delivery",
      toolId: "git.deliver",
      outcome: "ok",
      latencyMs: result.latencyMs,
      summary: url ? `Pull Request geöffnet: ${url}` : "Pull Request geöffnet",
    });
    return { delivered: url };
  } catch (error) {
    const verdict = verdictOf(error);
    if (verdict === "pending") {
      if (!state.engineDeliveryAsked) {
        state.engineDeliveryAsked = true;
        await recordRunStep(context, armId, {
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
      return failed("Die Freigabe wurde abgelehnt.");
    if (verdict && typeof verdict === "object" && "denied" in verdict)
      return failed("In diesem Arbeitsbereich nicht erlaubt.");
    endedMeanwhile();
    return failed(error instanceof Error ? error.message : String(error));
  }
}

const EDITS = new Set([
  "workspace.write",
  "workspace.replace",
  "workspace.delete",
  "workspace.rename",
]);

export type LoopWorkOutcome =
  /** `note` goes under the answer: where the work is, or why it is not. */
  | { kind: "done"; note: string }
  /** The checks are red: the agent goes on with their output. */
  | { kind: "repair"; output: string }
  | { kind: "waiting" };

/**
 * What happens to the agent loop's work once it says it is done, in an
 * autonomous run: check it, have it repaired, deliver it -- as the engine's
 * driver does. In the other modes the agent delivers when the task asks.
 */
export async function finishLoopWork(input: {
  context: ArmStageContext;
  armId: ArmId;
  session: WorkspaceSession;
  toolbox: Toolbox;
  /** The run works for a GitHub repository and may open a pull request. */
  delivers: boolean;
  answer: string;
  steps: AgentStep[];
  /** The loop ran into one of its limits before the task was done. */
  unfinished: boolean;
}): Promise<LoopWorkOutcome> {
  const { context, session } = input;
  if (!(await runsAutonomously(context))) return { kind: "done", note: "" };
  const edits = input.steps.filter(
    (step) => step.outcome === "ok" && EDITS.has(step.toolId ?? ""),
  ).length;
  if (!input.unfinished) {
    const repair = await selfCheck({
      session,
      state: context.state,
      stageId: context.work.stageId,
      edits,
      workUntil: context.workUntil,
      signal: context.signal,
      report: (type, summary) =>
        context.runtime
          .activity(type, summary, {}, "user")
          .then(() => undefined),
    });
    if (repair) return { kind: "repair", output: repair.output };
  }
  if (!input.delivers) return { kind: "done", note: "" };
  const result = await deliverRun({
    context,
    armId: input.armId,
    session,
    toolbox: input.toolbox,
    answer: input.answer,
    edits,
    unfinished: input.unfinished,
  });
  if (result === "waiting") return { kind: "waiting" };
  if (typeof result === "string") return { kind: "done", note: "" };
  if ("failed" in result)
    return {
      kind: "done",
      note: `Der Pull Request konnte nicht geöffnet werden: ${deliveryProblem(result.failed)}`,
    };
  return {
    kind: "done",
    note: result.delivered ? `Pull Request: ${result.delivered}` : "",
  };
}
