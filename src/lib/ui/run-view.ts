import type { RunSnapshot } from "../runtime/types";
import { approvalView, type ApprovalView } from "./approval-view";
import {
  armLabel,
  failureMessage,
  runStatus,
  STAGE_STATE_LABEL,
  stageState,
  verdict,
  type StageState,
  type Tone,
  stageLabel,
} from "./labels";
import { iso, list, num, obj, str } from "./records";

// A run, as the person who started it follows it.
//
// Derived only from the persisted snapshot: stages and their states, the
// events the runtime marked user-visible, approvals and attempts. No model
// reasoning is read or shown -- event summaries are written by the runtime,
// not by the model thinking aloud.

export const TERMINAL = new Set(["completed", "failed", "cancelled"]);

export type StageView = {
  id: string;
  name: string;
  state: StageState;
  stateLabel: string;
  durationMs: number | null;
  verdictLabel: string | null;
  verdictTone: Tone | null;
  waitsOn: string[];
};

export type RunView = {
  runId: string;
  objective: string;
  status: string;
  statusLabel: string;
  tone: Tone;
  live: boolean;
  armId: string | null;
  armLabel: string;
  composition: string[];
  stages: StageView[];
  doneCount: number;
  totalCount: number;
  progress: number;
  current: StageView | null;
  currentStep: string | null;
  /** The run's steps; `note` marks a message the person sent to the run. */
  evidence: Array<{
    id: string;
    label: string;
    at: string;
    note?: true;
    /** The step opens to its command, output or diff (fetched on open). */
    traced?: true;
  }>;
  pendingApprovals: ApprovalView[];
  approvals: ApprovalView[];
  failure: { stage: string | null; message: string } | null;
  memoryCount: number | null;
  /** The agent's own task list, as its latest step sent it. */
  todos: Array<{ text: string; done: boolean }>;
  /** Notes the person sent to the run while it worked, oldest first. */
  notes: Array<{ id: string; text: string; at: string }>;
  /** What the run produced for the person (reports, code, files), oldest first. */
  results: Array<{ id: string; title: string; kind: string }>;
};

/** Artifacts the runtime keeps for itself, not results for the person. */
const INTERNAL_ARTIFACTS = new Set(["verification", "task_analysis"]);

/** What a live run's current step says while it waits for the person. */
export const WAITING_STEP = "Wartet auf deine Freigabe";

/** The run's results: every artifact except the runtime's own records. */
export function runResults(artifacts: RunSnapshot["artifacts"] | undefined) {
  return (artifacts ?? [])
    .map((artifact) => ({
      id: str(artifact, "id") ?? "",
      title: (str(artifact, "title") ?? "").trim(),
      kind: str(artifact, "kind") ?? "artifact",
    }))
    .filter(
      (artifact) =>
        artifact.id && artifact.title && !INTERNAL_ARTIFACTS.has(artifact.kind),
    );
}

/** The task list of the latest agent step that carried one. */
export function latestTodos(events: RunSnapshot["events"]) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!;
    if (event.type !== "agent.step") continue;
    const todos = event.data?.todos;
    if (!Array.isArray(todos)) continue;
    return todos
      .filter(
        (todo): todo is { text: string; done?: unknown } =>
          Boolean(todo) &&
          typeof todo === "object" &&
          typeof (todo as { text?: unknown }).text === "string",
      )
      .slice(0, 12)
      .map((todo) => ({
        text: todo.text.slice(0, 160),
        done: todo.done === true,
      }));
  }
  return [];
}

function duration(stage: unknown, now: number) {
  const started = iso(stage, "started_at");
  if (!started) return null;
  const completed = iso(stage, "completed_at");
  const end = completed ? Date.parse(completed) : now;
  const value = end - Date.parse(started);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * What ended a failed run, as its class and its text. A ceiling or a gate of
 * the run names itself. Otherwise it is the last attempt of the stage that
 * failed: other stages may have had trouble too, and got over it.
 */
export function failureCause(
  {
    run,
    attempts,
  }: {
    run: Pick<RunSnapshot["run"], "errorCode" | "errorMessage">;
    attempts: RunSnapshot["attempts"];
  },
  failedStageId: string | undefined,
): [string | null | undefined, string | null | undefined] {
  if (run.errorCode === "budget_exhausted")
    return [run.errorMessage ?? run.errorCode, null];
  if (run.errorCode && run.errorCode !== "stage_failed")
    return [run.errorCode, run.errorMessage];
  const attempt = [...attempts]
    .reverse()
    .find(
      (row) =>
        (!failedStageId || str(row, "stage_id") === failedStageId) &&
        (str(row, "failure_class") || str(row, "last_error")),
    );
  return [
    str(attempt, "failure_class") ?? run.errorCode,
    str(attempt, "last_error") ?? run.errorMessage,
  ];
}

export function deriveRunView(
  snapshot: RunSnapshot,
  now = Date.now(),
): RunView {
  const status = runStatus(snapshot.run.status);
  const names = new Map(
    snapshot.stages.map((stage) => [
      str(stage, "id") ?? "",
      str(stage, "name") ?? "Schritt",
    ]),
  );
  const waits = new Map<string, string[]>();
  for (const edge of snapshot.dependencies ?? []) {
    const stageId = str(edge, "stage_id");
    const dependsOn = str(edge, "depends_on_stage_id");
    if (!stageId || !dependsOn) continue;
    waits.set(stageId, [
      ...(waits.get(stageId) ?? []),
      names.get(dependsOn) ?? "einem früheren Schritt",
    ]);
  }

  const stages: StageView[] = snapshot.stages.map((stage, index) => {
    const id = str(stage, "id") ?? String(index);
    const state = stageState(str(stage, "status"));
    const verdictStatus = str(stage, "verifier_status");
    const verdictInfo = verdictStatus ? verdict(verdictStatus) : null;
    return {
      id,
      name: stageLabel(str(stage, "name") ?? "Schritt"),
      state,
      stateLabel: STAGE_STATE_LABEL[state],
      durationMs: state === "pending" ? null : duration(stage, now),
      verdictLabel: verdictInfo?.label ?? null,
      verdictTone: verdictInfo?.tone ?? null,
      waitsOn: waits.get(id) ?? [],
    };
  });

  const doneCount = stages.filter(
    (stage) => stage.state === "done" || stage.state === "skipped",
  ).length;
  const live = !TERMINAL.has(snapshot.run.status);
  const current =
    stages.find((stage) => stage.state === "running") ??
    stages.find((stage) => stage.state === "waiting") ??
    (live ? (stages.find((stage) => stage.state === "pending") ?? null) : null);

  const userEvents = snapshot.events.filter(shownToPerson);
  const evidence = userEvents.slice(-40).map((event) => ({
    id: event.id,
    label: event.summary,
    at: event.at,
    ...(event.type === "user.note" ? { note: true as const } : {}),
    ...(event.traced ? { traced: true as const } : {}),
  }));

  const approvals = snapshot.approvals.map((row) =>
    approvalView({ ...row, run_id: snapshot.run.id }, now),
  );

  let failure: RunView["failure"] = null;
  if (snapshot.run.status === "failed") {
    const failedStage = stages.find((stage) => stage.state === "failed");
    failure = {
      stage: failedStage?.name ?? null,
      message: failureMessage(...failureCause(snapshot, failedStage?.id)),
    };
  }

  // A run held for the person's decision says so, not what it did last.
  const pendingApprovals = approvals.filter((approval) => approval.decidable);
  const waiting = pendingApprovals.length > 0;

  const memoryEvent = snapshot.events.find(
    (event) => event.type === "memory.retrieved",
  );
  const routing = obj(snapshot.run.acceptanceContract, "routing");

  return {
    runId: snapshot.run.id,
    objective: snapshot.run.objective,
    status: snapshot.run.status,
    statusLabel: status.label,
    tone: status.tone,
    live,
    armId: snapshot.run.armId ?? null,
    armLabel: armLabel(snapshot.run.armId),
    composition: list(routing, "composition").map(String),
    stages,
    doneCount,
    totalCount: stages.length,
    progress: stages.length ? doneCount / stages.length : 0,
    current,
    currentStep: live
      ? waiting
        ? WAITING_STEP
        : (userEvents.at(-1)?.summary ?? null)
      : null,
    evidence,
    pendingApprovals,
    approvals,
    failure,
    memoryCount: num(memoryEvent?.data, "count"),
    todos: latestTodos(snapshot.events),
    notes: snapshot.events
      .filter((event) => event.type === "user.note")
      .map((event) => ({ id: event.id, text: event.summary, at: event.at })),
    results: runResults(snapshot.artifacts),
  };
}

/**
 * The run's own work, as the person reads it in the timeline, the code
 * console and the status line: tool steps, the workspace and its checks,
 * research, attachments, the result. How the run was routed, the skills,
 * memory and strategy it was given, plan revisions, critics' and
 * verifiers' verdicts are bookkeeping: the workbench's views and the
 * operators' logs show them, never as a step (owner's review 2026-12-15:
 * "Routed to Coding", "Selected 2 skills" read as jargon). A new event
 * type stays off the timeline until it is listed here.
 */
export const PERSON_EVENTS = new Set([
  "agent.step",
  "attachments.retrieved",
  "planning",
  "plan.persisted",
  "analysis.completed",
  "model.completed",
  "team.critic",
  "team.revised",
  "user.note",
  "completed",
  "failed",
  "cancelled",
  "run.abandoned",
]);
export const PERSON_PREFIXES = ["workspace.", "sandbox.", "research.", "qa."];

export function shownToPerson(event: { type: string; visibility: string }) {
  if (event.visibility !== "user") return false;
  return (
    PERSON_EVENTS.has(event.type) ||
    PERSON_PREFIXES.some((prefix) => event.type.startsWith(prefix))
  );
}

export type ResumeSummary = {
  completed: string[];
  inProgress: string | null;
  attention: string[];
};

/** What changed while the person was away: finished steps and open asks. */
export function resumeSummary(view: RunView): ResumeSummary {
  const attention = [
    ...view.pendingApprovals.map((approval) => `Freigabe: ${approval.title}`),
    ...(view.failure ? [view.failure.message] : []),
  ];
  return {
    completed: view.stages
      .filter((stage) => stage.state === "done")
      .map((stage) => stage.name),
    inProgress: view.live ? (view.current?.name ?? null) : null,
    attention,
  };
}
