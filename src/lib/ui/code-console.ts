// The live console of a Code run (owner's request 2026-11-30: Osirus Code
// with the feel of a coding harness). Pure parts, unit tested: what kind of
// step an activity line is, how long each step took, which task comes next,
// and the word shown while the model thinks between steps.

export type StepKind =
  | "read"
  | "write"
  | "run"
  | "test"
  | "search"
  | "git"
  | "setup"
  | "step"
  | "note";

/** The label a person reads in front of a step. */
export const STEP_KIND_LABEL: Record<StepKind, string> = {
  read: "Lesen",
  write: "Schreiben",
  run: "Befehl",
  test: "Test",
  search: "Suche",
  git: "Git",
  setup: "Vorbereitung",
  step: "Schritt",
  note: "Du",
};

// Order matters: "Test geschrieben" is writing a test, "Tests ausgeführt"
// is running them, "Branch gepusht" is Git.
const KINDS: Array<[StepKind, RegExp]> = [
  ["git", /\b(branch|commit|pull request|gepusht|push|merge|rebase)\b|github/i],
  [
    "test",
    /\b(tests?|prüfungen?|checks?)\b.*\b(ausgeführt|gestartet|grün|rot|bestanden|fehlgeschlagen|laufen|läuft)\b|\b(geprüft|bestanden|fehlgeschlagen)\b/i,
  ],
  [
    "write",
    /\b(geschrieben|schreibt|geändert|ändert|bearbeitet|ersetzt|angelegt|erstellt|umbenannt|gelöscht|eingefügt|ergänzt|behoben|korrigiert)\b/i,
  ],
  [
    "run",
    /\b(ausgeführt|führt|gestartet|startet|installiert|gebaut|build|befehl|npm|pnpm|yarn|pytest|cargo|make)\b/i,
  ],
  [
    "read",
    /\b(gelesen|liest|lesen|angesehen|geöffnet|untersucht|analysiert)\b/i,
  ],
  ["search", /\b(gesucht|durchsucht|gefunden|erkundet|aufgelistet|sucht)\b/i],
  [
    "setup",
    /\b(arbeitsumgebung|workspace|bereit|fähigkeiten|vorgehen|geplant|plant|planned|selected)\b/i,
  ],
];

export function stepKind(label: string): StepKind {
  for (const [kind, pattern] of KINDS) if (pattern.test(label)) return kind;
  return "step";
}

export type ConsoleStep = {
  id: string;
  label: string;
  at: string;
  kind: StepKind;
  /** Time until the next step began; null for the step still running. */
  durationMs: number | null;
  /** It opens to its command, output or diff. */
  traced?: true;
};

/** The run's activity as console rows, each with the time it took. */
export function consoleSteps(
  evidence: ReadonlyArray<{
    id: string;
    label: string;
    at: string;
    /** A message the person sent to the run: shown as theirs, not a step. */
    note?: true;
    traced?: true;
  }>,
): ConsoleStep[] {
  return evidence.map((item, index) => {
    const next = evidence[index + 1];
    const started = Date.parse(item.at);
    const ended = next ? Date.parse(next.at) : NaN;
    const durationMs =
      Number.isFinite(started) && Number.isFinite(ended)
        ? Math.max(0, ended - started)
        : null;
    return {
      id: item.id,
      label: item.label,
      at: item.at,
      kind: item.note ? "note" : stepKind(item.label),
      durationMs,
      ...(item.traced ? { traced: true as const } : {}),
    };
  });
}

/** "12 s", "1:05 Min." */
export function shortDuration(ms: number) {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")} Min.`;
}

export type TodoView = {
  text: string;
  state: "done" | "current" | "open";
};

/** The agent's task list: what is done, the one in progress, what is open. */
export function todoStates(
  todos: ReadonlyArray<{ text: string; done: boolean }>,
): TodoView[] {
  let current = false;
  return todos.map((todo) => {
    if (todo.done) return { text: todo.text, state: "done" };
    if (!current) {
      current = true;
      return { text: todo.text, state: "current" };
    }
    return { text: todo.text, state: "open" };
  });
}

/** The task after the one in progress ("Nächster Schritt"), if any. */
export function nextTodo(
  todos: ReadonlyArray<{ text: string; done: boolean }>,
) {
  const open = todos.filter((todo) => !todo.done);
  return open[1]?.text ?? null;
}

/** Words for the moments the model thinks between two steps. */
export const THINKING_VERBS = [
  "Überlegt",
  "Wägt ab",
  "Plant den nächsten Schritt",
  "Liest sich ein",
  "Formt die Lösung",
  "Prüft die Idee",
  "Feilt",
  "Verknüpft",
] as const;

/** A step older than this counts as done: the model is thinking again. */
export const THINKING_AFTER_MS = 9_000;

/** The verb for this moment: changes every few seconds, same for everyone. */
export function thinkingVerb(now: number, everyMs = 3_000) {
  const index = Math.floor(now / everyMs) % THINKING_VERBS.length;
  return THINKING_VERBS[index]!;
}
