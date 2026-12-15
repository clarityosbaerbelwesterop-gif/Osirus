"use client";

import {
  Activity,
  Brain,
  FileText,
  ImageOff,
  ListChecks,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import type { RunSnapshot } from "@/lib/runtime/types";
import { approvalView } from "@/lib/ui/approval-view";
import {
  activityLabel,
  armLabel,
  formatDuration,
  relativeTime,
  toolLabel,
  verdict,
} from "@/lib/ui/labels";
import { list, num, obj, str } from "@/lib/ui/records";
import { shownToPerson, type RunView } from "@/lib/ui/run-view";
import { isToolEvent } from "@/lib/ui/workbench-view";
import { ApprovalCard } from "../../approvals/approval-card";
import { Badge } from "../../ui/badge";
import { EmptyState } from "../../ui/empty-state";
import { StatusIcon } from "../../ui/status-icon";
import { TraceChevron, TracedStep } from "../../run-status/step-trace";

// Workbench views read from the run snapshot. Each shows recorded runtime
// state in plain words; where there is nothing, it says so.

export function ActivityPanel({ view }: { view: RunView }) {
  if (!view.evidence.length)
    return (
      <EmptyState icon={Activity} title="Noch keine Aktivität">
        Schritte erscheinen, sobald der Lauf sie aufzeichnet.
      </EmptyState>
    );
  return (
    <ol className="timeline">
      {[...view.evidence].reverse().map((item) => (
        <li key={item.id}>
          <span className="timeline-dot" aria-hidden="true" />
          {item.traced ? (
            <TracedStep runId={view.runId} eventId={item.id}>
              <span className="timeline-label">
                {activityLabel(item.label)}
                <TraceChevron />
              </span>
            </TracedStep>
          ) : (
            <span className="timeline-label">{activityLabel(item.label)}</span>
          )}
          <time className="subtle tabular" dateTime={item.at}>
            {relativeTime(item.at)}
          </time>
        </li>
      ))}
    </ol>
  );
}

export function PlanPanel({ view }: { view: RunView }) {
  if (!view.stages.length)
    return (
      <EmptyState icon={ListChecks} title="Noch kein Plan">
        Der Plan erscheint, sobald der Lauf startet.
      </EmptyState>
    );
  return (
    <div className="wb-section">
      <AgentTodos view={view} />
      <RunNotes view={view} />
      {view.composition.length > 1 ? (
        <p className="subtle wb-note">
          Kombiniert {view.composition.map(armLabel).join(" → ")}
        </p>
      ) : null}
      <ol className="plan">
        {view.stages.map((stage, index) => (
          <li key={stage.id} className="plan-step" data-state={stage.state}>
            <StatusIcon state={stage.state} />
            <div className="plan-body">
              <span className="plan-name">
                <span className="subtle tabular">{index + 1}.</span>{" "}
                {stage.name}
              </span>
              <span className="subtle plan-meta">
                {stage.stateLabel}
                {stage.durationMs !== null ? (
                  <>
                    {" · "}
                    <span className="stage-duration">
                      {formatDuration(stage.durationMs)}
                    </span>
                  </>
                ) : (
                  ""
                )}
                {stage.waitsOn.length
                  ? ` · nach ${stage.waitsOn.join(", ")}`
                  : ""}
              </span>
            </div>
            {stage.verdictLabel ? (
              <Badge tone={stage.verdictTone ?? "neutral"}>
                {stage.verdictLabel}
              </Badge>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The agent's own task list, as its latest step sent it. */
function AgentTodos({ view }: { view: RunView }) {
  if (!view.todos.length) return null;
  const done = view.todos.filter((todo) => todo.done).length;
  const current = view.live ? view.todos.findIndex((todo) => !todo.done) : -1;
  return (
    <section className="wb-section" aria-label="Aufgaben des Agenten">
      <p className="wb-heading">
        Aufgaben des Agenten{" "}
        <span className="subtle tabular">
          {done}/{view.todos.length} erledigt
        </span>
      </p>
      <ol className="plan">
        {view.todos.map((todo, index) => {
          const state = todo.done
            ? "done"
            : index === current
              ? "running"
              : "pending";
          return (
            <li
              key={`${index}:${todo.text}`}
              className="plan-step"
              data-state={state}
            >
              <StatusIcon state={state} />
              <span className="plan-name">{todo.text}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/**
 * Notes to the running agent, like comments on its plan: it reads them
 * before its next step. Only while the run still works.
 */
function RunNotes({ view }: { view: RunView }) {
  const [text, setText] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">(
    "idle",
  );
  const [sent, setSent] = useState<Array<{ id: string; text: string }>>([]);
  const shown = [
    ...view.notes,
    ...sent.filter((note) => !view.notes.some((row) => row.id === note.id)),
  ];
  if (!view.live && !shown.length) return null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const note = text.trim();
    if (!note || state === "sending") return;
    setState("sending");
    try {
      const response = await fetch(`/api/runtime/${view.runId}/notes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: note }),
      });
      if (!response.ok) throw new Error(String(response.status));
      const body = (await response.json()) as { id: string };
      setSent((rows) => [...rows, { id: body.id, text: note }]);
      setText("");
      setState("sent");
    } catch {
      setState("error");
    }
  }

  return (
    <section className="wb-section" aria-label="Anmerkungen an den Agenten">
      {shown.length ? (
        <ul className="plan">
          {shown.map((note) => (
            <li key={note.id} className="plan-step" data-state="done">
              <span className="subtle plan-meta">Deine Anmerkung</span>
              <span className="plan-name">{note.text}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {view.live ? (
        <form className="wb-section" onSubmit={submit}>
          <label className="wb-note subtle" htmlFor={`note-${view.runId}`}>
            Anmerkung an den Agenten. Er berücksichtigt sie vor seinem nächsten
            Schritt.
          </label>
          <textarea
            id={`note-${view.runId}`}
            className="textarea"
            rows={2}
            maxLength={1000}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="z. B. Nimm das vorhandene Repo statt ein neues anzulegen."
          />
          <button
            type="submit"
            className="btn btn-secondary wb-preview-open"
            disabled={!text.trim() || state === "sending"}
          >
            {state === "sending" ? "Wird gesendet …" : "An den Agenten senden"}
          </button>
          {state === "error" ? (
            <p className="wb-note" role="alert">
              Nicht gesendet. Der Lauf ist vielleicht schon fertig.
            </p>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}

export function ToolsPanel({ snapshot }: { snapshot: RunSnapshot }) {
  const events = snapshot.events.filter(
    (event) => shownToPerson(event) && isToolEvent(event.type, event.data),
  );
  if (!events.length)
    return (
      <EmptyState icon={Wrench} title="Keine Werkzeuge genutzt">
        Werkzeug- und Sandbox-Aktivität dieses Laufs erscheint hier.
      </EmptyState>
    );
  return (
    <ol className="rows">
      {events.map((event) => (
        <li key={event.id} className="row-item">
          <Wrench size={15} aria-hidden="true" className="tone-muted" />
          <div>
            <p>{activityLabel(event.summary)}</p>
            {typeof event.data.toolId === "string" ? (
              <p className="subtle">{toolLabel(event.data.toolId)}</p>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

export function VerificationPanel({ snapshot }: { snapshot: RunSnapshot }) {
  const stages = snapshot.stages.filter((stage) =>
    str(stage, "verifier_status"),
  );
  if (!stages.length)
    return (
      <EmptyState icon={ShieldCheck} title="Noch keine Prüfungen">
        Urteile und die Belege dahinter erscheinen hier.
      </EmptyState>
    );
  return (
    <ol className="checks">
      {stages.map((stage, index) => {
        const info = verdict(str(stage, "verifier_status"));
        const verification = obj(stage, "verification");
        return (
          <li key={str(stage, "id") ?? String(index)} className="check-group">
            <div className="check-head">
              <p className="check-name">{str(stage, "name") ?? "Schritt"}</p>
              <Badge tone={info.tone}>{info.label}</Badge>
            </div>
            {typeof verification?.summary === "string" ? (
              <p className="subtle">{verification.summary}</p>
            ) : null}
            <ul className="check-list">
              {list(verification, "checks").map((check, checkIndex) => {
                const status = str(check, "status") ?? "";
                const passed = status === "passed";
                const failed = status === "failed";
                return (
                  <li key={str(check, "id") ?? String(checkIndex)}>
                    <StatusIcon
                      state={passed ? "done" : failed ? "failed" : "skipped"}
                      size={14}
                    />
                    <span className="wrap-anywhere">
                      {str(check, "detail") ?? str(check, "id") ?? "Prüfung"}
                    </span>
                  </li>
                );
              })}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}

export function MemoryPanel({ snapshot }: { snapshot: RunSnapshot }) {
  const event = snapshot.events.find(
    (item) => item.type === "memory.retrieved",
  );
  const items = list(event?.data, "items").map((item) => ({
    id: str(item, "id") ?? "",
    verification: str(item, "verification") ?? "unverified",
    excerpt: str(item, "excerpt") ?? "",
  }));
  const count = num(event?.data, "count");
  if (!event || !count)
    return (
      <EmptyState icon={Brain} title="Kein Gedächtnis genutzt">
        Nichts aus früherer Arbeit ist in diesen Lauf eingeflossen.
      </EmptyState>
    );
  return (
    <div className="wb-section">
      <p className="subtle wb-note">
        {count === 1
          ? "1 Eintrag aus früherer Arbeit ist in diesen Lauf eingeflossen."
          : `${count} Einträge aus früherer Arbeit sind in diesen Lauf eingeflossen.`}
      </p>
      <ul className="rows">
        {items.map((item) => (
          <li key={item.id} className="row-item">
            <Brain size={15} aria-hidden="true" className="tone-muted" />
            <div>
              <p>{item.excerpt}</p>
              <p className="subtle">
                {item.verification === "verified" ? "Geprüft" : "Nicht geprüft"}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ArtifactsPanel({
  snapshot,
  onRefresh,
}: {
  snapshot: RunSnapshot;
  onRefresh: () => void;
}) {
  const approvals = snapshot.approvals.map((row) =>
    approvalView({ ...row, run_id: snapshot.run.id }),
  );
  if (!snapshot.artifacts.length && !approvals.length)
    return (
      <EmptyState icon={FileText} title="Keine Artefakte">
        Dateien und Dokumente, die dieser Lauf speichert, erscheinen hier.
      </EmptyState>
    );
  return (
    <div className="wb-section">
      {snapshot.artifacts.length ? (
        <ul className="rows">
          {snapshot.artifacts.map((artifact, index) => (
            <ArtifactRow
              key={str(artifact, "id") ?? String(index)}
              artifact={artifact}
              runId={snapshot.run.id}
            />
          ))}
        </ul>
      ) : null}
      {approvals.length ? (
        <section className="stack" aria-labelledby="run-approvals">
          <h3 className="wb-heading" id="run-approvals">
            Freigaben
          </h3>
          {approvals.map((approval) => (
            <ApprovalCard
              key={approval.id}
              approval={approval}
              runId={snapshot.run.id}
              onDecided={onRefresh}
              compact
            />
          ))}
        </section>
      ) : null}
    </div>
  );
}

function ArtifactRow({
  artifact,
  runId,
}: {
  artifact: Record<string, unknown>;
  runId: string;
}) {
  const id = str(artifact, "id");
  const title = str(artifact, "title") ?? "Artefakt";
  const kind = str(artifact, "kind") ?? "artifact";
  const content = obj(artifact, "content");
  if (
    id &&
    kind === "screenshot" &&
    str(artifact, "content_type") === "image/png"
  ) {
    const viewport = content ? str(content, "viewport") : null;
    const src = `/api/runtime/${runId}/artifacts/${id}`;
    return (
      <li className="row-item wb-shot">
        <a href={src} target="_blank" rel="noopener noreferrer">
          {/* eslint-disable-next-line @next/next/no-img-element -- private, auth-gated bytes */}
          <img
            src={src}
            alt={`Screenshot der App (Breite: ${viewport ?? "unbekannt"})`}
            loading="lazy"
            decoding="async"
          />
        </a>
        <p className="subtle">{title}</p>
      </li>
    );
  }
  if (kind === "screenshot-unavailable") {
    const failures = content ? list(content, "failures") : [];
    const first = failures[0] as Record<string, unknown> | undefined;
    return (
      <li className="row-item">
        <ImageOff size={15} aria-hidden="true" className="tone-muted" />
        <div>
          <p>{title}</p>
          <p className="subtle">
            {(first && str(first, "detail")) ??
              "Der Lauf konnte keine Screenshots aufnehmen."}
          </p>
        </div>
      </li>
    );
  }
  return (
    <li className="row-item">
      <FileText size={15} aria-hidden="true" className="tone-muted" />
      <div>
        <p>{title}</p>
        <p className="subtle">{kind.replace(/_/g, " ")}</p>
      </div>
    </li>
  );
}
