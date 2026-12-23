import type { RememberedFact } from "@/lib/agents/memories";

// Reads the Agents chat stream: "data: {json}" frames separated by a blank line.

/** One command the bot ran on its own cloud computer. */
export type ComputerStepView = {
  command: string;
  reason: string;
  exitCode: number | null;
  output: string;
  durationMs: number;
};

/** A file the bot's computer produced, shown as a downloadable artifact. */
export type ComputerArtifactView = {
  path: string;
  size: number | null;
};

/** One read a bot ran on its own while working on a message. */
export type ToolStepView = {
  id: string;
  label: string;
  reason: string;
  status: "running" | "done" | "failed";
  error: string | null;
};

/** One action on a bot's card; it runs only once the person approves it. */
export type ToolActionView = {
  id: string;
  label: string;
  arguments: Record<string, unknown>;
  reason: string;
  status: "pending" | "running" | "done" | "failed" | "denied";
  error: string | null;
};

/** A bot's card: the reads it ran, the actions that wait for approval. */
export type ToolBundleView = {
  id: string;
  /** Somebody else gave the task: they decide, this card only shows. */
  othersCard?: true;
  status: "pending" | "held" | "running" | "settled";
  steps: ToolStepView[];
  actions: ToolActionView[];
};

export type ChatStreamEvent =
  | {
      type: "start";
      sessionId: string;
      title: string;
      created: boolean;
      cached: boolean;
    }
  | { type: "text"; text: string }
  /** Web sources the answer may cite as [n]. */
  | {
      type: "sources";
      sources: Array<{ n: number; title: string; url: string; domain: string }>;
    }
  /** The answer starts over (another model took over before any text). */
  | { type: "reset" }
  /** A bot asks to use one of the person's MCP tools; nothing has run yet. */
  | {
      type: "tool_request";
      messageId: string;
      request: {
        id: string;
        label: string;
        arguments: Record<string, unknown>;
        reason: string;
        status: "pending" | "running" | "done" | "failed" | "denied";
        error: string | null;
      };
    }
  /** A read the bot runs on its own, as it starts and as it finishes. */
  | { type: "tool_step"; step: ToolStepView }
  /** The actions of this turn wait on one card; nothing of them has run. */
  | { type: "tool_bundle"; messageId: string; bundle: ToolBundleView }
  | { type: "reasoning"; text: string }
  /** The bot's cloud computer: starting up, then each command it ran. */
  | { type: "computer"; phase: "open" | "finished" | "failed" }
  | { type: "computer"; phase: "running"; command: string }
  | { type: "computer"; step: ComputerStepView }
  /** Files the bot's computer produced, downloadable as artifacts. */
  | { type: "artifacts"; files: ComputerArtifactView[] }
  | {
      type: "done";
      messageId: string | null;
      latencyMs: number;
      /** Served from the answer cache: no model call, nothing charged. */
      cached?: boolean;
      usage?: { inputTokens?: number; outputTokens?: number };
    }
  /** After "done": what the bot kept from the person's message. */
  | { type: "memory"; facts: RememberedFact[] }
  | { type: "error"; code: string; message: string; retryAfterMs?: number };

export function parseChatFrames(buffer: string): {
  events: ChatStreamEvent[];
  rest: string;
} {
  const frames = buffer.split(/\r?\n\r?\n/);
  const rest = frames.pop() ?? "";
  const events: ChatStreamEvent[] = [];
  for (const frame of frames) {
    const payload = frame
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .join("\n");
    if (!payload) continue;
    try {
      events.push(JSON.parse(payload) as ChatStreamEvent);
    } catch {
      // a broken frame is skipped; the stream goes on
    }
  }
  return { events, rest };
}

export async function* readChatStream(
  response: Response,
): AsyncGenerator<ChatStreamEvent> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseChatFrames(buffer);
      buffer = parsed.rest;
      for (const event of parsed.events) yield event;
    }
    const tail = parseChatFrames(`${buffer}\n\n`);
    for (const event of tail.events) yield event;
  } finally {
    reader.releaseLock();
  }
}
