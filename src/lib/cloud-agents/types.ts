import type { CodingPermission } from "../coding/intent";
import type { EffortId } from "../product/surfaces";
import type { Tone } from "../ui/labels";

// What the server says about a cloud agent and the pages show. No server
// code here: both sides import it.

export type CloudAgentStatus =
  | "starting"
  | "working"
  | "waiting"
  | "paused"
  | "stopping"
  | "done"
  | "failed"
  | "stopped";

export const CLOUD_AGENT_STATUS: Record<
  CloudAgentStatus,
  { label: string; tone: Tone }
> = {
  starting: { label: "Startet", tone: "accent" },
  working: { label: "Läuft", tone: "accent" },
  waiting: { label: "Wartet auf deine Freigabe", tone: "warning" },
  paused: { label: "Pausiert", tone: "neutral" },
  stopping: { label: "Wird gestoppt", tone: "neutral" },
  done: { label: "Fertig", tone: "success" },
  failed: { label: "Fehlgeschlagen", tone: "danger" },
  stopped: { label: "Gestoppt", tone: "neutral" },
};

const OVER: ReadonlySet<CloudAgentStatus> = new Set([
  "done",
  "failed",
  "stopped",
]);

/** Its last run is over: nothing happens until the person writes again. */
export function isOver(status: CloudAgentStatus) {
  return OVER.has(status);
}

/**
 * An agent's status, read from its latest run. `starting` is a start in
 * progress whose run does not exist yet; without a run and without one the
 * start broke off.
 */
export function cloudAgentStatus(input: {
  runStatus: string | null;
  starting?: boolean;
  paused?: boolean;
  /** The run's last request was decided; it goes on with the next slice. */
  decided?: boolean;
}): CloudAgentStatus {
  if (input.starting) return "starting";
  switch (input.runStatus) {
    case null:
      return "failed";
    case "completed":
      return "done";
    case "failed":
      return "failed";
    case "cancelled":
      return "stopped";
    case "cancelling":
      return "stopping";
  }
  if (input.paused) return "paused";
  switch (input.runStatus) {
    case "waiting_for_approval":
      return input.decided ? "working" : "waiting";
    case "created":
    case "planning":
    case "queued":
      return "starting";
    default:
      return "working";
  }
}

export type CloudAgentItem = {
  id: string;
  title: string;
  /** The beginning of the goal, for the list. */
  goal: string;
  kind: "code" | "task";
  /** The repository's address, or the demo project's value. */
  repository: string | null;
  branch: string | null;
  status: CloudAgentStatus;
  /**
   * What it does now, or what it asks to do; once it is over, what came of
   * it in a sentence or two, or why it failed.
   */
  activity: string | null;
  startedBy: { bot: false } | { bot: true; id: string | null; name: string };
  demo: boolean;
  archived: boolean;
  /** Its latest run. */
  runId: string | null;
  startedAt: string;
  endedAt: string | null;
  pullRequest: string | null;
};

export type CloudAgentMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: string;
  runId: string | null;
};

/** A file the agent left behind. */
export type CloudAgentFile = {
  id: string;
  path: string;
  mediaType: string;
  bytes: number;
  /** One patch with everything it changed in a repository. */
  changes: boolean;
};

export type CloudAgentDetail = CloudAgentItem & {
  /** The whole goal. */
  goal: string;
  sessionId: string | null;
  messages: CloudAgentMessage[];
  files: CloudAgentFile[];
  /** Until when the files are kept. */
  filesUntil: string | null;
  /** How the latest run works, and the next one unless the person changes it. */
  permission: CodingPermission;
  model: string | null;
  effort: EffortId | null;
  /** In words why a start broke off before there was a run. */
  problem: string | null;
};

export type CloudAgentView = "all" | "active" | "done" | "archive";

export const CLOUD_AGENT_VIEWS: Array<{ id: CloudAgentView; label: string }> = [
  { id: "all", label: "Alle" },
  { id: "active", label: "Aktiv" },
  { id: "done", label: "Fertig" },
  { id: "archive", label: "Archiv" },
];

export function cloudAgentView(value: unknown): CloudAgentView {
  return CLOUD_AGENT_VIEWS.some((view) => view.id === value)
    ? (value as CloudAgentView)
    : "all";
}

export type CloudAgentCounts = Record<CloudAgentView, number>;

/** What this person may start right now. */
export type CloudAgentRoom = {
  atOnce: number;
  /** How many of theirs are at work. */
  atWork: number;
  demo: boolean;
  /** The demo of the last 24 hours is used: free again then. */
  demoFreeAt: string | null;
};

export type CloudAgentList = {
  agents: CloudAgentItem[];
  /** Older finished agents exist beyond this page. */
  more: boolean;
  counts: CloudAgentCounts;
  room: CloudAgentRoom;
};
