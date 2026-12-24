"use client";

import { ChevronRight, RotateCcw } from "lucide-react";
import { chatStatusLine } from "@/lib/ui/chat-status";
import { activityLabel, relativeTime } from "@/lib/ui/labels";
import type { RunView } from "@/lib/ui/run-view";
import { ApprovalCard } from "../approvals/approval-card";
import { CodeConsole, CodeConsoleStarting } from "../run-status/code-console";
import { TraceChevron, TracedStep } from "../run-status/step-trace";
import { Button } from "../ui/button";

/** Every step so far; one that ran a command or changed a file opens. */
function Steps({ view }: { view: RunView }) {
  return (
    <details className="disclosure">
      <summary>
        <ChevronRight size={14} aria-hidden="true" className="chevron" />
        Alle Schritte ({view.evidence.length})
      </summary>
      <ol className="run-evidence">
        {view.evidence.map((step) => (
          <li key={step.id}>
            {step.traced ? (
              <TracedStep runId={view.runId} eventId={step.id}>
                <span>
                  {activityLabel(step.label)}
                  <TraceChevron />
                </span>
              </TracedStep>
            ) : (
              <span>{activityLabel(step.label)}</span>
            )}
            <time className="subtle tabular" dateTime={step.at}>
              {relativeTime(step.at)}
            </time>
          </li>
        ))}
      </ol>
    </details>
  );
}

/**
 * The agent's latest run where it stands in the conversation: what needs the
 * person first, then what it does now, and why it stopped if it failed.
 */
export function AgentRun({
  view,
  over,
  problem,
  onDecided,
  onAgain,
}: {
  /** Null until the first look at a run that has only just begun. */
  view: RunView | null;
  over: boolean;
  /** Why there is no run at all, in words. */
  problem: string | null;
  onDecided: () => void;
  /** The same task once more; null while that is under way. */
  onAgain: (() => void) | null;
}) {
  const failure = over ? (view?.failure?.message ?? problem) : null;
  if (over && !failure && !view?.evidence.length) return null;
  return (
    <section className="ca-run" aria-label="Arbeit des Cloud Agents">
      {view?.pendingApprovals.map((approval) => (
        <ApprovalCard
          key={approval.id}
          approval={approval}
          runId={view.runId}
          onDecided={onDecided}
        />
      ))}
      {over ? null : view ? (
        <CodeConsole
          view={view}
          line={chatStatusLine(view.status, null)}
          name="Cloud Agent"
        />
      ) : (
        <CodeConsoleStarting line="Dein Cloud Agent bekommt seinen Computer" />
      )}
      {failure ? (
        <div className="notice notice-danger ca-failure" role="status">
          <span>{failure}</span>
          <Button
            size="sm"
            icon={RotateCcw}
            disabled={!onAgain}
            onClick={onAgain ?? undefined}
          >
            Noch einmal versuchen
          </Button>
        </div>
      ) : null}
      {view?.evidence.length ? <Steps view={view} /> : null}
    </section>
  );
}
