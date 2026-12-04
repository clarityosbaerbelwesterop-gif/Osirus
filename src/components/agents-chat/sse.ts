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
  | { type: "reasoning"; text: string }
  /** The bot's cloud computer: starting up, then each command it ran. */
  | { type: "computer"; phase: "open" }
  | { type: "computer"; step: ComputerStepView }
  /** Files the bot's computer produced, downloadable as artifacts. */
  | { type: "artifacts"; files: ComputerArtifactView[] }
  | {
      type: "done";
      messageId: string | null;
      latencyMs: number;
      /** The model that wrote the answer (a model name, no service). */
      model?: string | null;
      /** Served from the answer cache: no model call, nothing charged. */
      cached?: boolean;
      usage?: { inputTokens?: number; outputTokens?: number };
    }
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
