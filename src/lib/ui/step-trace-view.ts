// A step's trace as the run views show it (owner's review 2026-12-15,
// point 2). The trace arrives from the network, so every field is checked
// here and anything unexpected is dropped rather than shown.

import type { StepTrace } from "../agent/step-trace";

const MAX_TEXT = 20_000;

const text = (value: unknown) =>
  typeof value === "string" && value.trim()
    ? value.slice(0, MAX_TEXT)
    : undefined;

/** A trace with only the fields that are what they claim, or null. */
export function readTrace(value: unknown): StepTrace | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const trace: StepTrace = {
    ...(text(raw.command) ? { command: text(raw.command) } : {}),
    ...(Number.isInteger(raw.exitCode)
      ? { exitCode: raw.exitCode as number }
      : {}),
    ...(text(raw.output) ? { output: text(raw.output) } : {}),
    ...(text(raw.path) ? { path: text(raw.path) } : {}),
    ...(text(raw.diff) ? { diff: text(raw.diff) } : {}),
  };
  return Object.keys(trace).length ? trace : null;
}

export type DiffLine = {
  kind: "add" | "remove" | "context" | "hunk" | "file";
  text: string;
};

/** Diff lines with their kind: what is added, removed, kept, a header. */
export function diffLines(diff: string): DiffLine[] {
  return diff.split("\n").map((line) => {
    if (/^(diff --git|index |--- |\+\+\+ |new file|deleted file)/.test(line))
      return { kind: "file", text: line };
    if (line.startsWith("@@")) return { kind: "hunk", text: line };
    if (line.startsWith("+")) return { kind: "add", text: line };
    if (line.startsWith("-")) return { kind: "remove", text: line };
    return { kind: "context", text: line };
  });
}

/** "Exit 0" or "Exit 1": how a command ended, for its badge. */
export function exitLabel(exitCode: number | undefined) {
  return exitCode === undefined ? null : `Exit ${exitCode}`;
}
