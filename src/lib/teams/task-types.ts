// A team's tasks, their history and who is away, for the server and the
// browser. No server imports.

export const TASK_STATES = ["open", "in_progress", "blocked", "done"] as const;
export type TaskState = (typeof TASK_STATES)[number];

export const STATE_LABEL: Record<TaskState, string> = {
  open: "Offen",
  in_progress: "In Arbeit",
  blocked: "Blockiert",
  done: "Erledigt",
};

export const TASK_PRIORITIES = ["urgent", "high", "normal", "low"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const PRIORITY_LABEL: Record<TaskPriority, string> = {
  urgent: "Dringend",
  high: "Hoch",
  normal: "Normal",
  low: "Niedrig",
};

/** The longest texts the database takes (migration 050). */
export const TASK_LIMITS = {
  title: 160,
  detail: 8_000,
  comment: 4_000,
  report: 20_000,
} as const;

/** The most tasks one list shows. */
export const LISTED_TASKS = 200;

export type TaskView = {
  id: string;
  title: string;
  state: TaskState;
  priority: TaskPriority;
  /** A calendar day, as 2026-12-24. */
  dueOn: string | null;
  assigneeId: string | null;
  updatedAt: string;
  comments: number;
  /** The AI has written a report on it. */
  reported: boolean;
  /** The name of the customer it is about. */
  customer?: string | null;
};

/** The customer a task is about, and which of their deals. */
export type TaskAbout = {
  customerId: string;
  customerName: string;
  dealId: string | null;
  dealTitle: string | null;
};

export type TaskDetail = Omit<
  TaskView,
  "comments" | "reported" | "customer"
> & {
  about?: TaskAbout | null;
  detail: string;
  createdBy: string | null;
  createdAt: string;
  /** The AI stands in for the absent assignee and has not finished yet. */
  covering: boolean;
};

export type TaskEventKind =
  | "created"
  | "edited"
  | "assigned"
  | "unassigned"
  | "state"
  | "comment"
  | "report"
  | "handover"
  | "refused"
  | "failed";

export type Named = { id: string | null; name: string | null };

export type TaskEvent = {
  id: string;
  kind: TaskEventKind;
  /** The AI wrote or did this, standing in for `actor`. */
  byAi: boolean;
  actor: Named;
  from: Named;
  to: Named;
  fromState: TaskState | null;
  toState: TaskState | null;
  fields: EditedField[];
  body: string | null;
  createdAt: string;
};

export type EditedField = "title" | "detail" | "priority" | "due" | "customer";

const FIELD_LABEL: Record<EditedField, string> = {
  title: "Titel",
  detail: "Beschreibung",
  priority: "Priorität",
  due: "Fälligkeit",
  customer: "die Zuordnung zum Kunden",
};

/** "a, b und c" */
export function listed(words: readonly string[]) {
  return words.length < 2
    ? (words[0] ?? "")
    : `${words.slice(0, -1).join(", ")} und ${words.at(-1)}`;
}

/** Someone in the history; an account that was deleted has no name. */
export const nameOf = (person: Named) => person.name ?? "Ehemaliges Mitglied";

/** Who did it, as the history shows it. */
export const actorOf = (event: Pick<TaskEvent, "byAi" | "actor">) =>
  event.byAi
    ? `Die KI für ${event.actor.name ?? "ein ehemaliges Mitglied"}`
    : nameOf(event.actor);

/** What happened, to be read after the name of whoever did it. */
export function eventText(event: TaskEvent): string {
  const { from, to } = event;
  const toSelf = to.id !== null && to.id === event.actor.id;
  const toWhom = to.name ?? "einem ehemaligen Mitglied";
  switch (event.kind) {
    case "created":
      return to.id === null || toSelf
        ? "hat die Aufgabe angelegt"
        : `hat die Aufgabe angelegt und ${toWhom} gegeben`;
    case "edited":
      return `hat ${listed(event.fields.map((field) => FIELD_LABEL[field]))} geändert`;
    case "assigned":
      return toSelf
        ? "hat die Aufgabe übernommen"
        : `hat die Aufgabe ${toWhom} gegeben`;
    case "unassigned":
      return from.name
        ? `hat die Zuständigkeit entfernt (vorher ${from.name})`
        : "hat die Zuständigkeit entfernt";
    case "state":
      return `hat den Status auf „${STATE_LABEL[event.toState ?? "open"]}“ gesetzt`;
    case "comment":
      return "hat kommentiert";
    case "report":
      return "hat einen Bericht geschrieben";
    case "handover":
      return `hat die Aufgabe ${toWhom} übergeben`;
    case "refused":
      return "konnte die Aufgabe nicht übernehmen: Das Kontingent ist aufgebraucht";
    case "failed":
      return "hat es zweimal versucht und keinen Bericht zustande gebracht";
  }
}

// Away -----------------------------------------------------------------------

export const COVERS = ["none", "report", "handover"] as const;
export type Cover = (typeof COVERS)[number];

export type AbsenceView = {
  userId: string;
  /** The last day away. */
  until: string;
  cover: Cover;
  /** Who takes the tasks over (handover). */
  coverId: string | null;
};

/** What happens to one's own tasks while one is away. */
export function coverText(cover: Cover, colleague?: string) {
  if (cover === "none") return "Deine Aufgaben warten so lange.";
  // A colleague who left the team takes nothing over: the report stays.
  return cover === "handover" && colleague
    ? `Die KI bereitet deine offenen Aufgaben vor, ${colleague} übernimmt sie.`
    : "Die KI arbeitet an deinen offenen Aufgaben und hinterlässt auf jeder einen Bericht.";
}

/** What became of a task while its member was away. */
export type CoveredTask = {
  taskId: string;
  title: string;
  state: TaskState;
  outcome: "reported" | "handed_over" | "failed" | "refused";
  /** The colleague it went to. */
  colleagueId: string | null;
};

export type AwayOutcome =
  | "away"
  | "changed"
  | "no_team"
  | "no_seat"
  | "past"
  | "too_far"
  | "no_colleague"
  | "colleague_away";

export const AWAY_MESSAGE: Record<
  Exclude<AwayOutcome, "away" | "changed" | "no_team">,
  string
> = {
  no_seat:
    "Dafür brauchst du einen Platz in einem aktiven Team. Unter „Plan“ steht, was gerade fehlt.",
  past: "Dieser Tag ist schon vorbei. Wähle heute oder einen späteren Tag.",
  too_far: "Das ist mehr als ein Jahr. Wähle einen früheren Tag.",
  no_colleague:
    "Wähle, wer deine Aufgaben übernimmt. Die Person braucht einen Platz im Team.",
  colleague_away:
    "Diese Person ist gerade selbst abwesend. Wähle jemand anderen oder lass die KI Berichte schreiben.",
};
