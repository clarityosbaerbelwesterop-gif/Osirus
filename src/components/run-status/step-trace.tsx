"use client";

import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { StepTrace } from "@/lib/agent/step-trace";
import { diffLines, exitLabel, readTrace } from "@/lib/ui/step-trace-view";

// A step that opens to what it did: the command and its output, or the
// diff it made (owner's review 2026-12-15, point 2). The trace is fetched
// once, when the person first opens the step, and kept for the page's
// lifetime: a finished step never changes.

const loaded = new Map<string, StepTrace>();

type Load =
  | { state: "idle" | "loading" | "failed" }
  | { state: "ready"; trace: StepTrace };

export function TraceBody({ trace }: { trace: StepTrace }) {
  const exit = exitLabel(trace.exitCode);
  return (
    <div className="step-trace-body">
      {trace.command ? (
        <p className="trace-command">
          <code>
            <span aria-hidden="true">$ </span>
            {trace.command}
          </code>
          {exit ? (
            <span
              className="trace-exit"
              data-ok={trace.exitCode === 0 || undefined}
            >
              {exit}
            </span>
          ) : null}
        </p>
      ) : null}
      {trace.path && !trace.command ? (
        <p className="trace-path">
          <code>{trace.path}</code>
        </p>
      ) : null}
      {trace.output ? (
        <pre
          className="trace-block trace-output"
          // Scrolls when long: focusable, so a keyboard can scroll it.
          tabIndex={0}
          role="group"
          aria-label="Ausgabe"
        >
          {trace.output}
        </pre>
      ) : null}
      {trace.diff ? (
        <pre
          className="trace-block trace-diff"
          tabIndex={0}
          role="group"
          aria-label="Änderung"
        >
          {diffLines(trace.diff).map((line, index) => (
            <span key={index} className="trace-line" data-kind={line.kind}>
              {line.text}
            </span>
          ))}
        </pre>
      ) : null}
    </div>
  );
}

/**
 * The mark that a line opens, glued to the line's last word: a word joiner
 * keeps it from wrapping onto a line of its own.
 */
export function TraceChevron() {
  return (
    <span className="step-trace-end" aria-hidden="true">
      {"\u2060"}
      <ChevronRight size={12} className="step-trace-chevron" />
    </span>
  );
}

/**
 * A step line that opens to its trace. `children` is the line itself, with
 * a TraceChevron after its words; a class lets a view lay the line out.
 */
export function TracedStep({
  runId,
  eventId,
  className,
  children,
}: {
  runId: string;
  eventId: string;
  className?: string;
  children?: ReactNode;
}) {
  const key = `${runId}:${eventId}`;
  const [load, setLoad] = useState<Load>(() => {
    const trace = loaded.get(key);
    return trace ? { state: "ready", trace } : { state: "idle" };
  });

  const fetchTrace = async () => {
    setLoad({ state: "loading" });
    try {
      const response = await fetch(
        `/api/runtime/${encodeURIComponent(runId)}/steps/${encodeURIComponent(eventId)}`,
      );
      const body = response.ok ? await response.json() : null;
      const trace = readTrace(body?.trace);
      if (!trace) throw new Error("no_trace");
      loaded.set(key, trace);
      setLoad({ state: "ready", trace });
    } catch {
      setLoad({ state: "failed" });
    }
  };

  return (
    <details
      className={className ? `step-trace ${className}` : "step-trace"}
      onToggle={(event) => {
        if (event.currentTarget.open && load.state === "idle")
          void fetchTrace();
      }}
    >
      <summary className="step-trace-summary">
        {children}
        <span className="sr-only"> – Details</span>
      </summary>
      {load.state === "ready" ? (
        <TraceBody trace={load.trace} />
      ) : load.state === "failed" ? (
        <p className="step-trace-note" role="status">
          Details konnten nicht geladen werden.{" "}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void fetchTrace()}
          >
            Erneut versuchen
          </button>
        </p>
      ) : (
        <p className="step-trace-note" role="status">
          Lädt …
        </p>
      )}
    </details>
  );
}
