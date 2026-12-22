export type Capability =
  | "general"
  | "coding"
  | "research"
  | "math_science"
  | "data"
  | "multimodal"
  | "computer_use";

export type RunStatus =
  | "created"
  | "planning"
  | "queued"
  | "running"
  | "waiting_for_approval"
  | "verifying"
  | "repairing"
  | "blocked"
  | "cancelling"
  | "cancelled"
  | "failed"
  | "completed";

export type StageStatus =
  | "pending"
  | "running"
  | "waiting"
  | "blocked"
  | "failed"
  | "completed"
  | "skipped"
  | "cancelled";

export type RuntimeEvent = {
  id: string;
  runId: string;
  stageId?: string | null;
  sequence: number;
  type: string;
  visibility: "user" | "internal";
  summary: string;
  at: string;
  data: Record<string, unknown>;
  parentEventId?: string | null;
  correlationId?: string | null;
  /** The step has a trace the person can open (fetched on demand). */
  traced?: true;
};

export type Checkpoint = {
  id: string;
  runId: string;
  stageId?: string | null;
  label: string;
  version: number;
  state: Record<string, unknown>;
  createdAt: string;
};

export type RuntimePacket =
  | { kind: "started"; runId: string; sessionId: string }
  | { kind: "event"; event: RuntimeEvent }
  | { kind: "delta"; runId: string; text: string }
  | { kind: "snapshot"; snapshot: RunSnapshot }
  | { kind: "done"; runId: string; status: RunStatus }
  | { kind: "error"; runId?: string; message: string };

export type VerdictStatus =
  "verified" | "rejected" | "conflicted" | "unverified";

/**
 * The model that actually served one run: its latest completed model call.
 * Absent entirely when no model call completed -- the chat shows nothing
 * rather than a guess.
 */
export type ModelCallSummary = {
  model: string;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
};

/**
 * A run as the browser gets it, on every poll. Its checkpoints are not part
 * of it: they hold the agent's working memory and its engine's access, and
 * only a resuming worker reads them (RuntimeRepository.loadLatestCheckpoint).
 */
export type RunSnapshot = {
  run: {
    id: string;
    sessionId: string;
    objective: string;
    status: RunStatus;
    output?: Record<string, unknown> | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    cancelRequested: boolean;
    /** Set while this run is paused. Absent or null means it is not paused. */
    pausedAt?: string | null;
    /** Which agent arm drove the run, once routing has decided. */
    armId?: string | null;
    /** What the run promised to deliver, written before execution. */
    acceptanceContract?: Record<string, unknown> | null;
  };
  stages: Array<Record<string, unknown>>;
  /**
   * One row per worker that took a stage, with its lease and outcome: the
   * newest three of each stage.
   */
  attempts: Array<Record<string, unknown>>;
  /** The DAG edges, so the plan can be drawn rather than assumed linear. */
  dependencies: Array<Record<string, unknown>>;
  artifacts: Array<Record<string, unknown>>;
  approvals: Array<Record<string, unknown>>;
  /** The steps the person may see; the runtime's own records are not sent. */
  events: RuntimeEvent[];
  messages: Array<{
    id: string;
    role: "user" | "assistant" | "system";
    content: string;
    createdAt: string;
    /** The run that wrote this message, when one did. */
    runId?: string | null;
  }>;
  /** Latest completed model call per run in this session, keyed by run id. */
  modelCalls?: Record<string, ModelCallSummary>;
};
