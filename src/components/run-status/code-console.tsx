"use client";

import { useSyncExternalStore } from "react";
import {
  consoleSteps,
  nextTodo,
  shortDuration,
  STEP_KIND_LABEL,
  THINKING_AFTER_MS,
  thinkingVerb,
  todoStates,
} from "@/lib/ui/code-console";
import { activityLabel } from "@/lib/ui/labels";
import type { RunView } from "@/lib/ui/run-view";
import { TraceChevron, TracedStep } from "./step-trace";

// The live console of a Code run (owner's request 2026-11-30: Osirus Code
// with the feel of a coding harness). One line per step with its kind, a
// status dot and the time it took; above them what is happening now, with a
// working spark, a timer and the step that comes next; beside them the
// agent's own task list. Written for Osirus; nothing here is a progress
// fraction or an internal stage id.

const VISIBLE_STEPS = 6;

function subscribeClock(onTick: () => void) {
  const timer = window.setInterval(onTick, 1000);
  return () => window.clearInterval(timer);
}

function useNow() {
  return useSyncExternalStore(
    subscribeClock,
    () => Math.floor(Date.now() / 1000) * 1000,
    () => null,
  );
}

function clock(fromIso: string | null, now: number | null) {
  if (!fromIso || now === null) return null;
  const started = Date.parse(fromIso);
  if (!Number.isFinite(started)) return null;
  const seconds = Math.max(0, Math.round((now - started) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The working spark: a four-pointed star that turns and breathes. */
function Spark({ still = false }: { still?: boolean }) {
  return (
    <svg
      className="cc-spark"
      data-still={still || undefined}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <path
        d="M8 0.8 9.6 6.4 15.2 8 9.6 9.6 8 15.2 6.4 9.6 0.8 8 6.4 6.4Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function CodeConsole({
  view,
  line,
  name = "Code",
}: {
  view: RunView;
  line: string;
  /** Who is at work: Code, or a cloud agent on its own page. */
  name?: string;
}) {
  const now = useNow();
  const waiting = view.status === "waiting_for_approval";
  const steps = consoleSteps(
    view.evidence.map((item) => ({
      ...item,
      label: activityLabel(item.label),
    })),
  );
  const latest = steps.at(-1) ?? null;
  const latestAt = latest ? Date.parse(latest.at) : NaN;
  // Between two steps the model thinks: a changing verb instead of the
  // last step's words, which are already done.
  const thinking =
    !waiting &&
    !view.failure &&
    now !== null &&
    Number.isFinite(latestAt) &&
    now - latestAt > THINKING_AFTER_MS;
  const headline =
    waiting || view.failure
      ? line
      : thinking && now !== null
        ? thinkingVerb(now)
        : (latest?.label ?? line);
  const todos = todoStates(view.todos);
  const done = todos.filter((todo) => todo.state === "done").length;
  const upcoming = nextTodo(view.todos);
  const shown = steps.slice(-VISIBLE_STEPS);
  const hidden = steps.length - shown.length;
  const time = clock(steps[0]?.at ?? null, now);

  return (
    <div
      className="live-run code-console"
      data-kind="coding"
      data-waiting={waiting}
      data-thinking={thinking || undefined}
    >
      <div className="cc-now">
        <Spark still={waiting} />
        <div className="cc-now-text">
          <p className="cc-headline" role="status" key={headline}>
            {headline}
          </p>
          <p className="cc-meta">
            {name}
            {time ? <span className="tabular"> · {time}</span> : null}
            {steps.length > 1 ? ` · ${steps.length} Aktionen` : ""}
            {todos.length ? ` · ${done} von ${todos.length} Aufgaben` : ""}
          </p>
          {upcoming && !waiting ? (
            <p className="cc-next">
              <span aria-hidden="true">↳ </span>Als Nächstes: {upcoming}
            </p>
          ) : null}
        </div>
      </div>

      {shown.length ? (
        <ol className="cc-steps" aria-label={`Schritte von ${name}`}>
          {hidden > 0 ? (
            <li className="cc-hidden">… {hidden} frühere Schritte</li>
          ) : null}
          {shown.map((step, index) => {
            const last = index === shown.length - 1;
            const running = last && !waiting && !thinking && !view.failure;
            const took =
              step.durationMs !== null ? (
                <span className="cc-took tabular">
                  {shortDuration(step.durationMs)}
                </span>
              ) : null;
            return (
              <li
                key={step.id}
                className="cc-step"
                data-kind={step.kind}
                data-state={running ? "running" : "done"}
              >
                <span className="cc-dot" aria-hidden="true" />
                {step.traced ? (
                  // Opened, its trace spans the whole row, not the label's
                  // column: a diff stays readable on a phone.
                  <TracedStep
                    runId={view.runId}
                    eventId={step.id}
                    className="cc-trace"
                  >
                    <span className="cc-kind">
                      {STEP_KIND_LABEL[step.kind]}
                    </span>
                    <span className="cc-label">
                      {step.label}
                      <TraceChevron />
                    </span>
                    {took}
                  </TracedStep>
                ) : (
                  <>
                    <span className="cc-kind">
                      {STEP_KIND_LABEL[step.kind]}
                    </span>
                    <span className="cc-label">{step.label}</span>
                    {took}
                  </>
                )}
              </li>
            );
          })}
        </ol>
      ) : null}

      {todos.length ? (
        <ol className="cc-todos" aria-label={`Aufgabenliste von ${name}`}>
          {todos.map((todo, index) => (
            <li key={`${index}-${todo.text}`} data-state={todo.state}>
              <span className="cc-check" aria-hidden="true">
                {todo.state === "done"
                  ? "✓"
                  : todo.state === "current"
                    ? ""
                    : "○"}
              </span>
              <span>{todo.text}</span>
              <span className="sr-only">
                {todo.state === "done"
                  ? " (erledigt)"
                  : todo.state === "current"
                    ? " (in Arbeit)"
                    : " (offen)"}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      <span className="live-run-sheen" aria-hidden="true" />
    </div>
  );
}

/** Before the first snapshot: the console, one honest line, nothing invented. */
export function CodeConsoleStarting({
  line = "Code bereitet die Arbeitsumgebung vor",
}: {
  line?: string;
}) {
  return (
    <div className="live-run code-console live-run-starting" data-kind="coding">
      <div className="cc-now">
        <Spark />
        <div className="cc-now-text">
          <p className="cc-headline" role="status">
            Startet
          </p>
          <p className="cc-meta">{line}</p>
        </div>
      </div>
      <span className="live-run-sheen" aria-hidden="true" />
    </div>
  );
}
