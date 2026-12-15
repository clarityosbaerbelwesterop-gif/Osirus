// What a Code step did, for the person to open (owner's review 2026-12-15,
// point 2: a step opens to its command, its output and its diff, as in the
// coding harnesses people compare Osirus with). Pure: built from a tool's
// input and result, cleaned, redacted and bounded before it is stored on
// the step's activity event. The loop's own state never holds it, so
// checkpoints stay small, and the run snapshot leaves it out: a person's
// browser fetches one trace when they open its step.

import { redact } from "../security/redact";
import type { ToolResult } from "../tools/registry";

export type StepTrace = {
  /** The command line the step ran. */
  command?: string;
  exitCode?: number;
  /** The end of what it printed: where a failure shows first. */
  output?: string;
  /** The file the step changed. */
  path?: string;
  /** The change as unified diff lines: "@@" header, "-", "+" and " ". */
  diff?: string;
};

export const TRACE_LIMITS = {
  command: 400,
  output: 4_000,
  diff: 6_000,
  /** Lines of a diff side, of a written file, of search matches. */
  lines: 80,
  /** Unchanged lines shown around a change. */
  context: 3,
} as const;

// Colour codes and cursor movement from test runners, and every control
// character but line breaks and tabs.
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b[@-_]/g;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

/** Printable, redacted text with Unix line breaks. */
export function cleanText(text: string) {
  return redact(
    text.replace(/\r\n?/g, "\n").replace(ANSI, "").replace(CONTROL, ""),
  );
}

/** The last `max` characters, cut at a line start, marked when cut. */
export function tailText(text: string, max: number) {
  if (text.length <= max) return text;
  const cut = text.slice(-max);
  const start = cut.indexOf("\n");
  return `…\n${start >= 0 && start < cut.length - 1 ? cut.slice(start + 1) : cut}`;
}

function linesOf(text: string) {
  const lines = text.split("\n");
  // A trailing newline ends the last line; it is not one more line.
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
}

function capped(lines: string[], sign: string, max: number) {
  const shown = lines.slice(0, max).map((line) => `${sign}${line}`);
  if (lines.length > max) shown.push(` … ${lines.length - max} weitere Zeilen`);
  return shown;
}

function bounded(diff: string[]) {
  const text = diff.join("\n");
  if (text.length <= TRACE_LIMITS.diff) return text;
  const cut = text.slice(0, TRACE_LIMITS.diff);
  return `${cut.slice(0, Math.max(cut.lastIndexOf("\n"), 0))}\n … gekürzt`;
}

/**
 * One exact replacement as a unified diff: the lines both sides share at
 * the start and the end become context, the rest is removed and added.
 * `line` is where the replaced text starts in the file, when known.
 */
export function replacementDiff(
  search: string,
  replacement: string,
  line?: number,
) {
  const before = linesOf(cleanText(search));
  const after = linesOf(cleanText(replacement));
  let head = 0;
  while (
    head < before.length &&
    head < after.length &&
    before[head] === after[head]
  )
    head += 1;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail += 1;
  const lead = before.slice(Math.max(0, head - TRACE_LIMITS.context), head);
  const removed = before.slice(head, before.length - tail);
  const added = after.slice(head, after.length - tail);
  const trail = before.slice(
    before.length - tail,
    before.length - tail + Math.min(tail, TRACE_LIMITS.context),
  );
  const start = (line ?? 1) + head - lead.length;
  const oldCount = lead.length + removed.length + trail.length;
  const newCount = lead.length + added.length + trail.length;
  return bounded([
    line === undefined
      ? "@@"
      : `@@ -${start},${oldCount} +${start},${newCount} @@`,
    ...lead.map((text) => ` ${text}`),
    ...capped(removed, "-", TRACE_LIMITS.lines),
    ...capped(added, "+", TRACE_LIMITS.lines),
    ...trail.map((text) => ` ${text}`),
  ]);
}

/** A whole file written: its lines as added, the first ones only. */
export function writtenDiff(content: string) {
  const lines = linesOf(cleanText(content));
  return bounded([
    `@@ -0,0 +1,${lines.length} @@`,
    ...capped(lines, "+", TRACE_LIMITS.lines),
  ]);
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown) =>
  typeof value === "string" && value ? value : undefined;

/**
 * The trace of one successful tool call, or nothing for a tool whose step
 * line already says everything (reading, listing, renaming). A failed call
 * has none: its reason is the step's failure detail.
 */
export function stepTrace(
  toolId: string,
  input: unknown,
  result: ToolResult,
): StepTrace | undefined {
  if (!result.ok) return undefined;
  const args = record(input);
  const data = record(result.data);
  switch (toolId) {
    case "workspace.run": {
      const command = text(data.command);
      if (!command) return undefined;
      const printed = [text(data.stdout), text(data.stderr)]
        .filter(Boolean)
        .join("\n");
      const output = tailText(
        cleanText(printed).trimEnd(),
        TRACE_LIMITS.output,
      );
      return {
        command: cleanText(command).slice(0, TRACE_LIMITS.command),
        ...(typeof data.exitCode === "number"
          ? { exitCode: data.exitCode }
          : {}),
        ...(output ? { output } : {}),
      };
    }
    case "workspace.replace": {
      const path = text(args.path);
      const search = text(args.search);
      if (!path || !search) return undefined;
      const line = typeof data.line === "number" ? data.line : undefined;
      return {
        path,
        diff: replacementDiff(search, String(args.replacement ?? ""), line),
      };
    }
    case "workspace.write": {
      const path = text(args.path);
      if (!path || typeof args.content !== "string") return undefined;
      return { path, diff: writtenDiff(args.content) };
    }
    case "workspace.search": {
      const matches = Array.isArray(data.matches)
        ? data.matches.filter((match) => typeof match === "string")
        : [];
      if (!matches.length) return undefined;
      return {
        output: tailText(
          cleanText(
            capped(matches as string[], "", TRACE_LIMITS.lines).join("\n"),
          ),
          TRACE_LIMITS.output,
        ),
      };
    }
    case "workspace.diff": {
      const patch = text(data.patch);
      if (!patch) return undefined;
      return { diff: bounded(linesOf(cleanText(patch))) };
    }
    default:
      return undefined;
  }
}
