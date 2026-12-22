import type { AgentTodo } from "../agent/decision";
import type { StepOutcome } from "../agent/loop";
import {
  cleanText,
  tailText,
  TRACE_LIMITS,
  writtenDiff,
  type StepTrace,
} from "../agent/step-trace";
import { createHash } from "node:crypto";
import { scrubEngineText } from "./brand";
import type { EngineAsk, EngineMessage, EnginePart } from "./client";

// What the Code engine did, in Osirus's words: each finished tool call
// becomes one step of the run's history, under the workspace tool it
// matches, with the same trace a step of Osirus's own loop carries
// (agent/step-trace.ts). An approval the engine waits for becomes the
// matching workspace tool call, so the person's approval card shows the
// command or the change exactly as it does for the loop.

export type EngineStep = {
  /** The part this step was made from; each part is recorded once. */
  partId: string;
  summary: string;
  toolId: string;
  outcome: StepOutcome;
  detail?: string;
  latencyMs: number;
  trace?: StepTrace;
  todos?: AgentTodo[];
};

type ToolPart = Extract<EnginePart, { type: "tool" }>;

const SHORT = 90;

function short(text: string, max = SHORT) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function str(value: unknown) {
  return typeof value === "string" ? value : "";
}

/** A path as the person knows it: relative to their repository. */
export function relativePath(path: string, root: string) {
  const base = root.replace(/\/+$/, "");
  if (base && (path === base || path.startsWith(`${base}/`)))
    return path.slice(base.length + 1) || ".";
  return path.replace(/^\/+/, "");
}

/**
 * The engine's unified diff, without its "Index:" banner and with paths
 * relative to the repository, cleaned and bounded like a loop step's.
 */
export function engineDiff(diff: string, root: string) {
  const lines = cleanText(diff)
    .split("\n")
    .filter((line) => !line.startsWith("Index: ") && !/^={10,}$/.test(line))
    .map((line) =>
      line.startsWith("--- ") || line.startsWith("+++ ")
        ? `${line.slice(0, 4)}${relativePath(line.slice(4).trim(), root)}`
        : line,
    );
  while (lines.length && lines.at(-1) === "") lines.pop();
  const text = lines.join("\n");
  if (text.length <= TRACE_LIMITS.diff) return text;
  const cut = text.slice(0, TRACE_LIMITS.diff);
  return `${cut.slice(0, Math.max(cut.lastIndexOf("\n"), 0))}\n … gekürzt`;
}

function todosOf(value: unknown): AgentTodo[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const todos = value
    .map((item) => {
      const row = (item ?? {}) as Record<string, unknown>;
      const text = short(str(row.content), 160);
      if (!text || row.status === "cancelled") return null;
      return { text, done: row.status === "completed" };
    })
    .filter((todo): todo is AgentTodo => todo !== null);
  return todos.length ? todos.slice(0, 30) : undefined;
}

function latency(part: ToolPart) {
  const time = (part.state as { time?: { start?: number; end?: number } }).time;
  return time?.start && time.end ? Math.max(0, time.end - time.start) : 0;
}

/** A rejected call says so in German; other failures keep their reason. */
function failure(error: string) {
  const rejected = /rejected permission/i.test(error);
  if (rejected) {
    const feedback = error.match(/feedback:\s*([\s\S]+)$/i)?.[1];
    return {
      label: "abgelehnt",
      detail: feedback ? short(cleanText(feedback), 200) : "Freigabe abgelehnt",
    };
  }
  // A turn ended on purpose (the run stopped, the permission tightened).
  if (/\babort/i.test(error)) return { label: "abgebrochen", detail: STOPPED };
  if (/denied|not allowed|prevents you/i.test(error))
    return { label: "nicht erlaubt", detail: short(cleanText(error), 200) };
  return { label: "fehlgeschlagen", detail: short(cleanText(error), 200) };
}

const STOPPED = "Abgebrochen, bevor der Schritt fertig war";

/**
 * A command's output without the engine's own words: it writes "(no
 * output)" for none and appends a note block when the command was aborted
 * or ran into its time limit (both end without an exit code).
 */
function shellOutput(text: string) {
  const notes: string[] = [];
  const output = text
    .replace(
      /\s*<(shell_metadata|bash_metadata|metadata)>([\s\S]*?)<\/\1>\s*$/,
      (_match, _tag, body: string) => {
        notes.push(body);
        return "";
      },
    )
    .replace(/^\s*\(no output\)\s*$/, "");
  return {
    output,
    aborted: notes.some((note) => /\baborted\b/i.test(note)),
    timedOut: notes.some((note) => /\btimeout\b/i.test(note)),
  };
}

/**
 * The step for one finished tool call, or null while it runs (or for a
 * call that is not shown, such as an engine-internal one).
 */
function rawStep(part: EnginePart, root: string): EngineStep | null {
  if (part.type !== "tool") return null;
  const call = part as ToolPart;
  const state = call.state;
  if (state.status !== "completed" && state.status !== "error") return null;
  const input = (state.input ?? {}) as Record<string, unknown>;
  const meta = (state.metadata ?? {}) as Record<string, unknown>;
  const path = relativePath(str(input.filePath) || str(input.path), root);
  const failed = state.status === "error";
  const why = failed ? failure(state.error) : null;
  const base = {
    partId: call.id,
    latencyMs: latency(call),
    outcome: (failed ? "error" : "ok") as StepOutcome,
    ...(why ? { detail: why.detail } : {}),
  };

  switch (call.tool) {
    case "bash": {
      const command = cleanText(str(input.command)).trim();
      const exit = typeof meta.exit === "number" ? meta.exit : undefined;
      const shell = shellOutput(
        cleanText(
          str(meta.output) ||
            (state.status === "completed" ? state.output : ""),
        ),
      );
      const output = shell.output;
      const shown = short(command, 70) || "Befehl";
      const summary = why
        ? `${shown} ${why.label}`
        : shell.aborted
          ? `${shown} abgebrochen`
          : shell.timedOut
            ? `${shown} nach Zeitlimit beendet`
            : exit !== undefined && exit !== 0
              ? `${shown} fehlgeschlagen (Exit ${exit})`
              : `${shown} ausgeführt`;
      return {
        ...base,
        // The engine reports a command it aborted as completed.
        ...(shell.aborted && !why
          ? { outcome: "error" as StepOutcome, detail: STOPPED }
          : {}),
        toolId: "workspace.run",
        // A command that ran and ended non-zero is a result, not a failed
        // step: the engine reads it and goes on, like the loop does.
        summary,
        ...(why
          ? {}
          : {
              trace: {
                command: command.slice(0, TRACE_LIMITS.command),
                ...(exit !== undefined ? { exitCode: exit } : {}),
                ...(output.trim()
                  ? { output: tailText(output, TRACE_LIMITS.output) }
                  : {}),
              },
            }),
      };
    }
    case "edit":
    case "multiedit":
    case "patch":
    case "apply_patch": {
      const diff =
        str(meta.diff) || str((meta.filediff as { patch?: unknown })?.patch);
      const target = path && path !== "." ? path : "Dateien";
      return {
        ...base,
        toolId: "workspace.replace",
        summary: why
          ? `${target}: Änderung ${why.label}`
          : `${target} geändert`,
        ...(!why && diff
          ? { trace: { path: target, diff: engineDiff(diff, root) } }
          : {}),
      };
    }
    case "write": {
      const content = str(input.content);
      const existed = meta.exists === true;
      return {
        ...base,
        toolId: "workspace.write",
        summary: why
          ? `${path}: Schreiben ${why.label}`
          : existed
            ? `${path} neu geschrieben`
            : `${path} angelegt`,
        ...(!why
          ? { trace: { path, diff: writtenDiff(cleanText(content)) } }
          : {}),
      };
    }
    case "read":
      return {
        ...base,
        toolId: "workspace.read",
        summary: why ? `${path}: Lesen ${why.label}` : `${path} gelesen`,
      };
    case "glob":
    case "grep":
    case "list": {
      const pattern = short(str(input.pattern) || path || ".", 60);
      const what =
        call.tool === "grep"
          ? "Im Code gesucht"
          : call.tool === "glob"
            ? "Dateien gesucht"
            : "Ordner angesehen";
      return {
        ...base,
        toolId: "workspace.search",
        summary: why
          ? `${what}: ${pattern} (${why.label})`
          : `${what}: ${pattern}`,
      };
    }
    case "todowrite": {
      const todos = todosOf(input.todos ?? meta.todos);
      const done = todos?.filter((todo) => todo.done).length ?? 0;
      return {
        ...base,
        toolId: "agent.todos",
        summary: todos
          ? `Plan aktualisiert: ${done} von ${todos.length} erledigt`
          : "Plan aktualisiert",
        ...(todos ? { todos } : {}),
      };
    }
    case "task":
      return {
        ...base,
        toolId: "agent.delegate",
        summary: `Teilaufgabe: ${short(str(input.description) || "Recherche im Code", 70)}${why ? ` (${why.label})` : ""}`,
      };
    case "webfetch": {
      let host = str(input.url);
      try {
        host = new URL(host).host;
      } catch {
        // keep the text as given
      }
      return {
        ...base,
        toolId: "research.fetch",
        summary: why
          ? `Webseite ${short(host, 60)} ${why.label}`
          : `Webseite gelesen: ${short(host, 60)}`,
      };
    }
    default:
      return {
        ...base,
        toolId: "agent.tool",
        summary: why ? `Schritt ${why.label}` : "Schritt ausgeführt",
      };
  }
}

/**
 * The step for one finished tool call, in the words a person reads. What
 * the engine printed about itself (its own name, paths) is rewritten, the
 * same way the relay keeps it from the model.
 */
export function engineStep(part: EnginePart, root: string): EngineStep | null {
  const step = rawStep(part, root);
  if (!step) return null;
  const trace = step.trace
    ? Object.fromEntries(
        Object.entries(step.trace).map(([key, value]) => [
          key,
          typeof value === "string" ? scrubEngineText(value) : value,
        ]),
      )
    : undefined;
  return {
    ...step,
    summary: scrubEngineText(step.summary),
    ...(step.detail ? { detail: scrubEngineText(step.detail) } : {}),
    ...(trace ? { trace: trace as StepTrace } : {}),
    ...(step.todos
      ? {
          todos: step.todos.map((todo) => ({
            ...todo,
            text: scrubEngineText(todo.text),
          })),
        }
      : {}),
  };
}

/** The finished tool calls of these messages, oldest first. */
export function finishedParts(messages: EngineMessage[]) {
  return messages
    .filter((message) => message.info.role === "assistant")
    .flatMap((message) => message.parts)
    .filter(
      (part) =>
        part.type === "tool" &&
        ((part as ToolPart).state.status === "completed" ||
          (part as ToolPart).state.status === "error"),
    );
}

/** What a message says, without its tool calls. */
function textOf(message: EngineMessage) {
  return message.parts
    .filter(
      (part): part is Extract<EnginePart, { type: "text" }> =>
        part.type === "text",
    )
    .map((part) => part.text)
    .join("\n")
    .trim();
}

/**
 * What the engine wrote last, whether or not it was done: the state of the
 * work when its turn was ended. Null when it wrote nothing.
 */
export function lastText(messages: EngineMessage[]) {
  for (const message of [...messages].reverse()) {
    if (message.info.role !== "assistant") continue;
    const text = textOf(message);
    if (text) return scrubEngineText(text);
  }
  return null;
}

/**
 * The engine's answer to the latest message it was sent: the text of its
 * last assistant message after that message, once it ended its turn
 * ("stop"). Null while it is still working, and while a message sent after
 * its last answer (a note of the person) is not answered yet.
 */
export function finalAnswer(messages: EngineMessage[]) {
  let lastUser = -1;
  messages.forEach((message, index) => {
    if (message.info.role === "user") lastUser = index;
  });
  const last = messages
    .slice(lastUser + 1)
    .reverse()
    .find((message) => message.info.role === "assistant");
  if (!last || !last.info.time?.completed) return null;
  if (last.info.finish === "tool-calls") return null;
  // An aborted turn (Osirus ended it for a stricter permission) has no
  // answer; the turn after it goes on with the work.
  if (last.info.error?.name === "MessageAbortedError") return null;
  return {
    id: last.info.id,
    text: scrubEngineText(textOf(last)),
    error: last.info.error ?? null,
    finish: last.info.finish ?? null,
  };
}

/** Where a call's text is cut to fit the tool's input, marked with its digest. */
function fitted(text: string, max: number) {
  if (text.length <= max) return text;
  const digest = createHash("sha256").update(text).digest("hex").slice(0, 16);
  const marker = ` … [gekürzt, ${text.length} Zeichen, Prüfsumme ${digest}]`;
  return `${text.slice(0, max - marker.length)}${marker}`;
}

const ARG_MAX = 400;
const ARGS_MAX = 30;

/**
 * A shell command as workspace.run arguments: `bash -c` and the command in
 * pieces of at most 400 characters, so the approval (its fingerprint and
 * its card) covers the whole command. A command too long for that is cut,
 * and the cut carries the whole command's digest, so an approval of one
 * long command never matches another.
 */
export function shellArgs(command: string) {
  const room = (ARGS_MAX - 1) * ARG_MAX;
  const text = fitted(command, room);
  const pieces: string[] = [];
  for (let at = 0; at < text.length; at += ARG_MAX)
    pieces.push(text.slice(at, at + ARG_MAX));
  return ["-c", ...(pieces.length ? pieces : [""])];
}

/**
 * An engine ask as the workspace tool call it amounts to: the call's own
 * input (found by its call id in the messages) in the shape that tool
 * takes, so the policy and the approval card treat it like the loop's.
 */
export function askAsToolCall(
  ask: EngineAsk,
  messages: EngineMessage[],
  root: string,
): { toolId: string; input: Record<string, unknown> } {
  const part = ask.tool
    ? (messages
        .flatMap((message) => message.parts)
        .find(
          (candidate) =>
            candidate.type === "tool" &&
            (candidate as ToolPart).callID === ask.tool?.callID,
        ) as ToolPart | undefined)
    : undefined;
  const input = ((part?.state as { input?: Record<string, unknown> })?.input ??
    {}) as Record<string, unknown>;
  const path = fitted(
    relativePath(
      str(input.filePath) || str(ask.metadata.filepath) || str(ask.patterns[0]),
      root,
    ),
    ARG_MAX,
  );
  if (ask.permission === "edit" && part?.tool === "write" && path)
    return {
      toolId: "workspace.write",
      input: { path, content: fitted(str(input.content), 400_000) },
    };
  if (
    ask.permission === "edit" &&
    part?.tool === "edit" &&
    path &&
    str(input.oldString)
  )
    return {
      toolId: "workspace.replace",
      input: {
        path,
        search: fitted(str(input.oldString), 50_000),
        replacement: fitted(str(input.newString), 200_000),
      },
    };
  if (ask.permission === "edit")
    return {
      // A patch over several files: the command that applies it is what
      // the person approves, shown with the files it touches.
      toolId: "workspace.run",
      input: {
        cmd: "patch",
        args: (ask.patterns.length ? ask.patterns : [path || "."])
          .slice(0, ARGS_MAX)
          .map((item) => fitted(relativePath(item, root), ARG_MAX)),
      },
    };
  if (ask.permission === "webfetch")
    return {
      toolId: "workspace.run",
      input: {
        cmd: "curl",
        args: [fitted(str(input.url) || ask.patterns[0] || "", ARG_MAX)],
      },
    };
  const command =
    str(input.command) ||
    str(ask.metadata.command) ||
    ask.patterns.join(" && ");
  return {
    toolId: "workspace.run",
    input: { cmd: "bash", args: shellArgs(command) },
  };
}
