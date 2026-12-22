import { checkPhaseLabel, counted } from "../ui/labels";
import type { Delivery } from "./delivery";
import type { SelfCheck } from "./self-check";

// What a person reads when an autonomous run is over, whichever way it
// ended: what changed, what was checked, what is open and where the pull
// request is. Built from what the run recorded, never from what the agent
// said about it.

type Check = { phase: string; command: string; exitCode: number | null };

/** Why there is no pull request, in the person's words. */
export function deliveryProblem(reason: string) {
  if (/^github_write_grant_missing/.test(reason))
    return "GitHub ist für diesen Arbeitsbereich nicht mit Schreibrecht verbunden. Verbinde es in den Einstellungen und starte die Aufgabe noch einmal.";
  if (/^pull_request_failed:(401|403)\b/.test(reason))
    return "GitHub hat das Öffnen abgelehnt. Prüfe, ob Osirus in diesem Repository Pull Requests öffnen darf.";
  if (/^push_failed\b.*(denied|403|not found)/is.test(reason))
    return "GitHub hat den neuen Branch abgelehnt. Prüfe, ob Osirus in diesem Repository schreiben darf.";
  if (/^push_refused_repository_config/.test(reason))
    return "Die Git-Einstellungen im Projekt leiten Zugriffe um. Osirus hat deshalb nichts hochgeladen.";
  return reason;
}

/** What a reader of the work has to know is not done. */
export function openPoints(input: {
  selfCheck: SelfCheck | null;
  unfinished: boolean;
}) {
  const points: string[] = [];
  if (input.unfinished)
    points.push(
      "Die Aufgabe ist nicht ganz fertig: Der Lauf hat vorher seine Grenze für Zeit oder Schritte erreicht.",
    );
  const check = input.selfCheck;
  if (check && check.status !== "passed")
    for (const run of check.runs) {
      if (run.exitCode === 0) continue;
      // Asked for and not checked yet, a repair is none.
      const repairs = check.repairs - (check.status === "failed" ? 0 : 1);
      const tries =
        repairs > 0
          ? ` auch nach ${counted(repairs, "Reparatur", "Reparaturen")}`
          : "";
      points.push(
        check.status === "blocked"
          ? `${checkPhaseLabel(run.phase)} ließ sich hier nicht prüfen (\`${run.command}\`): Der Arbeitsumgebung fehlt etwas oder das Netz war nicht erreichbar.`
          : `${checkPhaseLabel(run.phase)}${tries} nicht bestanden (\`${run.command}\`).`,
      );
    }
  return points;
}

const HEADING = "### Abschlussbericht";

/** Whether a message is a run's report, not the agent's own answer. */
export function isRunReport(content: string) {
  return content.startsWith(HEADING);
}

/** Files named in the report; the rest is counted. */
const FILES_SHOWN = 8;

export type RunFacts = {
  outcome: "completed" | "failed" | "cancelled";
  /** Why it failed, in the person's words. */
  failure?: string | null;
  files: string[];
  checks: Check[];
  selfCheck: SelfCheck | null;
  delivery: Delivery | null;
  deliveryProblem: string | null;
  unfinished: boolean;
  /** The run works for a GitHub repository and may open a pull request. */
  delivers: boolean;
};

function checked(facts: RunFacts) {
  const runs = facts.checks.length
    ? facts.checks
    : (facts.selfCheck?.runs ?? []);
  if (!runs.length)
    return facts.selfCheck?.status === "no_checks"
      ? "Das Repository hat keine Prüfungen hinterlegt."
      : "Nicht geprüft.";
  const named = (list: Check[]) =>
    list
      .map((run) => `${checkPhaseLabel(run.phase)} (\`${run.command}\`)`)
      .join(", ");
  const green = runs.filter((run) => run.exitCode === 0);
  const red = runs.filter((run) => run.exitCode !== 0);
  return [
    green.length ? `bestanden: ${named(green)}` : "",
    red.length ? `nicht bestanden: ${named(red)}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/**
 * The report, or null when the run's own answer says it all: it finished
 * and changed nothing (a question answered, a review written).
 */
export function runReport(facts: RunFacts): string | null {
  const changed = facts.files.length > 0;
  if (facts.outcome === "completed" && !changed && !facts.delivery) return null;
  const shown = facts.files.slice(0, FILES_SHOWN);
  const rest = facts.files.length - shown.length;
  const lines = [
    `**Geändert:** ${
      changed
        ? `${counted(facts.files.length, "Datei", "Dateien")}: ${shown.map((file) => `\`${file}\``).join(", ")}${rest > 0 ? ` und ${rest} weitere` : ""}`
        : "nichts"
    }`,
  ];
  if (changed) lines.push(`**Geprüft:** ${checked(facts)}`);
  const open = openPoints(facts);
  // The checks that ran last, where the self-check was not the last word.
  if (!open.length)
    for (const run of facts.checks)
      if (run.exitCode !== 0)
        open.push(
          `${checkPhaseLabel(run.phase)} nicht bestanden (\`${run.command}\`).`,
        );
  if (facts.outcome === "completed")
    lines.push(`**Offen:** ${open.length ? open.join(" ") : "nichts"}`);
  else if (open.length) lines.push(`**Offen:** ${open.join(" ")}`);
  if (facts.delivery)
    lines.push(
      `**Pull Request:** ${facts.delivery.url ?? `Branch \`${facts.delivery.branch}\``}${facts.delivery.draft ? " (Entwurf)" : ""}`,
    );
  else if (changed && facts.delivers)
    lines.push(
      `**Pull Request:** nicht geöffnet. ${
        facts.deliveryProblem
          ? deliveryProblem(facts.deliveryProblem)
          : facts.outcome === "completed"
            ? "Geändert haben sich nur Dateien, die eine Installation von selbst anpasst."
            : "Der Lauf endete vorher; die Änderungen siehst du unter „Änderungen“."
      }`,
    );
  const head = {
    completed: "",
    failed: ": nicht fertig geworden",
    cancelled: ": gestoppt",
  }[facts.outcome];
  return [
    `${HEADING}${head}`,
    ...(facts.outcome === "failed" && facts.failure ? [facts.failure] : []),
    lines.map((line) => `- ${line}`).join("\n"),
  ].join("\n\n");
}
