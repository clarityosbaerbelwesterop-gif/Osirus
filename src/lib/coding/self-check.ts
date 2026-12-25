import { checkPhaseLabel } from "../ui/labels";
import { checkSequence } from "./commands";
import { deliverable } from "./deliver-run";
import type { CheckRun, WorkspaceSession } from "./session";

// The self-check of an autonomous run: before its work is delivered, Osirus
// runs the repository's own checks on it. Red, the agent gets the output
// and repairs, three times at most; then the work goes out as it is, and
// the report says what is still red.
//
// One look at a time, for both ways a Code run works (the engine and the
// agent loop): the caller hands the text on to the agent and comes back
// when it says it is done. The state lies in the run's checkpoint, and the
// checks run as jobs in the workspace, so a slice that ends half-way costs
// nothing: the next one asks again and gets the same job's result.

/** Repairs asked for before the work goes out with what is still red. */
export const MAX_REPAIRS = 3;
/** A repair needs time to be made and checked before the run's time ends. */
const REPAIR_ROOM_MS = 5 * 60_000;
/** How much of a failed check's output the agent reads. */
const OUTPUT_CHARS = 5_000;

export type SelfCheck = {
  status:
    /** The checks run; a slice that ends meanwhile picks them up again. */
    | "running"
    /** The agent repairs. */
    | "open"
    | "passed"
    /** Still red after the repairs, or the agent changed nothing more. */
    | "failed"
    /** Red for a reason no change to the code repairs (network, tools). */
    | "blocked"
    | "no_checks"
    | "no_changes";
  repairs: number;
  /** The files the last check ran on. */
  files: string | null;
  /** The name of its jobs in the workspace. */
  job: string;
  runs: CheckRun[];
  /**
   * The agent said it was done and had changed nothing: the checks run once
   * to see whether that can be, and red ones are held out to it, once.
   */
  idle?: "checking" | "asked";
};

export function readSelfCheck(value: unknown): SelfCheck | null {
  const row = value as Partial<SelfCheck> | null | undefined;
  return row && typeof row.repairs === "number" && Array.isArray(row.runs)
    ? (row as SelfCheck)
    : null;
}

/** The first check that is red, and the one an agent can repair. */
export function redCheck(runs: CheckRun[]) {
  return runs.find((run) => run.exitCode !== 0) ?? null;
}

/** What the checks found, for the run's timeline. */
function outcomeText(runs: CheckRun[]) {
  const red = runs.filter((run) => run.exitCode !== 0);
  const shown = red.length ? red : runs;
  return `${shown.map((run) => checkPhaseLabel(run.phase)).join(", ")} ${red.length ? "nicht bestanden" : "bestanden"}`;
}

/** What the agent still has to do before its work goes out. */
export type Repair = {
  /** Osirus's own words: the task. */
  task: string;
  /** What the red checks printed: data, whatever it says. */
  output: string;
};

/** The task while a repair is asked for; null at any other time. */
export function repairTask(check: SelfCheck | null) {
  if (check?.status !== "open") return null;
  const red = check.runs.filter((run) => run.exitCode !== 0);
  if (check.repairs === 0)
    return check.idle === "asked" && red.length
      ? [
          `Du hast noch keine Datei geändert, und die Prüfungen dieses Repositorys sind nicht bestanden: ${red.map((run) => `${checkPhaseLabel(run.phase)} (\`${run.command}\`)`).join(", ")}.`,
          "Verlangt die Aufgabe eine Änderung, dann mach sie jetzt, prüfe sie und beende die Aufgabe danach mit deiner Zusammenfassung.",
          "Schwäche, überspringe oder lösche keine Tests und schalte keine Prüfung ab.",
          "Verlangt sie nur eine Auskunft, dann ändere nichts und beende sie mit deiner vollständigen Antwort.",
        ].join(" ")
      : null;
  return [
    `Osirus hat deine Änderungen mit den Prüfungen dieses Repositorys geprüft. Nicht bestanden: ${red.map((run) => `${checkPhaseLabel(run.phase)} (\`${run.command}\`)`).join(", ")}. Das ist Reparatur ${check.repairs} von ${MAX_REPAIRS}.`,
    "Behebe die Ursache und beende die Aufgabe danach wieder mit deiner Zusammenfassung.",
    "Schwäche, überspringe oder lösche keine Tests und schalte keine Prüfung ab.",
    "Gab es den Fehler schon vor deinen Änderungen und gehört er nicht zur Aufgabe, dann ändere dafür nichts und sage das in der Zusammenfassung.",
  ].join(" ");
}

function outputOf(runs: CheckRun[]) {
  const red = runs.filter((run) => run.exitCode !== 0);
  const room = Math.floor(OUTPUT_CHARS / Math.max(1, red.length));
  return red
    .map((run) =>
      [
        `$ ${run.command} (Exit-Code ${run.exitCode ?? "keiner"})`,
        `${run.stdout}\n${run.stderr}`.trim().slice(-room),
      ].join("\n"),
    )
    .join("\n\n");
}

/**
 * Check the finished work once. Returns what the agent still has to do, or
 * null when the work can go out; `state.selfCheck` says how it stands.
 * Throws when the slice ends first: ask again in the next one.
 */
export async function selfCheck(input: {
  session: WorkspaceSession;
  state: Record<string, unknown>;
  /** The stage the work belongs to; its checks are jobs under this name. */
  stageId: string;
  /** File changes the agent made. */
  edits: number;
  workUntil?: number;
  signal: AbortSignal;
  report: (type: string, summary: string) => Promise<void>;
}): Promise<Repair | null> {
  const { session, state } = input;
  const check: SelfCheck = readSelfCheck(state.selfCheck) ?? {
    status: "open",
    repairs: 0,
    files: null,
    job: "",
    runs: [],
  };
  const settle = (
    status: SelfCheck["status"],
    more: Partial<SelfCheck> = {},
  ) => {
    state.selfCheck = { ...check, ...more, status } satisfies SelfCheck;
    return null;
  };
  const ask = (more: Partial<SelfCheck> & { runs: CheckRun[] }): Repair => {
    settle("open", more);
    return {
      task: repairTask(readSelfCheck(state.selfCheck)) ?? "",
      output: outputOf(more.runs),
    };
  };

  if (check.status !== "running") {
    // Asked again after its last word (a delivery that was cut, or waited
    // for the person): it stands while the files are the same.
    const over = check.status !== "open";
    await session.refresh();
    const changed = deliverable(session.record.diff ?? "", input.edits);
    const checks = checkSequence(session.commands).length > 0;
    // Production 2026-12-25: asked to fix a failing test, the agent ran it,
    // saw it fail and called that its answer.
    if (!changed && (check.idle || !checks)) return settle("no_changes");
    if (!checks) return settle("no_checks");
    if (!changed) check.idle = "checking";
    const files = await session.workspace.filesId();
    // Asked to repair, the agent changed nothing: it sees no way, or the
    // failure is not this task's. Asking again would only cost.
    if (files !== null && files === check.files)
      return over ? null : settle("failed");
    check.files = files;
    // Other files are another check: its result is never an older one's.
    check.job = `selfcheck:${input.stageId}:${check.repairs}:${files ?? crypto.randomUUID()}`;
    settle("running");
  }

  const runs = await session.runChecks(input.signal, check.job, {
    styleTogether: true,
  });
  const red = redCheck(runs);
  const beyondRepair = runs.every(
    (run) => run.exitCode === 0 || run.analysis?.repairable === false,
  );
  const timeLeft = (input.workUntil ?? Number.POSITIVE_INFINITY) - Date.now();
  if (check.idle === "checking") {
    check.idle = "asked";
    if (beyondRepair || timeLeft < REPAIR_ROOM_MS)
      return settle("no_changes", { runs });
    await input.report(
      "workspace.checks_failed",
      `Selbstprüfung: noch nichts geändert, ${outcomeText(runs)}`,
    );
    return ask({ runs });
  }
  await input.report(
    red ? "workspace.checks_failed" : "workspace.checks_passed",
    `Selbstprüfung: ${outcomeText(runs)}`,
  );
  if (!red) return settle("passed", { runs });
  if (beyondRepair) return settle("blocked", { runs });
  if (check.repairs >= MAX_REPAIRS || timeLeft < REPAIR_ROOM_MS)
    return settle("failed", { runs });

  return ask({ runs, repairs: check.repairs + 1 });
}
