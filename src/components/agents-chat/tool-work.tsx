"use client";

import {
  CalendarDays,
  Check,
  ChevronRight,
  FileText,
  Loader2,
  Mail,
  Wrench,
  X,
} from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import {
  actionKind,
  fieldLabels,
  readableDate,
} from "@/lib/agents/action-fields";
import { cx } from "../ui/cx";
import type { ToolRequestView } from "./agents-chat";
import type { ToolActionView, ToolBundleView, ToolStepView } from "./sse";

// A bot's tool work in the chat: the reads it ran on its own (live while it
// works, folded once it answers) and the card of actions that wait for the
// person. Tool output never reaches the browser; only labels and statuses.

/** The person's answer for one action on a card. */
export type ToolDecisionInput = {
  id: string;
  approve: boolean;
  /** The input as the person approved it, when they changed it. */
  arguments?: Record<string, unknown>;
};

const ACTION_STATUS: Record<ToolActionView["status"], string> = {
  pending: "Wartet auf deine Freigabe",
  running: "Läuft …",
  done: "Ausgeführt",
  failed: "Fehlgeschlagen",
  denied: "Nicht ausgeführt",
};

function StepIcon(props: { status: ToolStepView["status"] }) {
  if (props.status === "running")
    return <Loader2 size={13} className="ac-spin" aria-hidden="true" />;
  if (props.status === "failed") return <X size={13} aria-hidden="true" />;
  return <Check size={13} aria-hidden="true" />;
}

function StepList(props: { steps: ToolStepView[] }) {
  return (
    <ul className="ac-steps-list">
      {props.steps.map((step) => (
        <li key={step.id} className={cx("ac-step", `ac-step-${step.status}`)}>
          <StepIcon status={step.status} />
          <span className="ac-step-label">{step.label}</span>
          {step.status === "failed" && step.error ? (
            <span className="ac-step-error">{step.error}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function stepsLabel(steps: ToolStepView[]) {
  const read = steps.filter((step) => step.status === "done").length;
  if (!read) return "Nachsehen hat nicht geklappt";
  return `${read === 1 ? "Eine Sache" : `${read} Sachen`} nachgesehen`;
}

/** The reads a bot ran on its own for one answer. */
export const ToolSteps = memo(function ToolSteps(props: {
  steps: ToolStepView[];
  /** The bot is still working: the list stays open and moves. */
  live: boolean;
}) {
  const [open, setOpen] = useState(false);
  const working =
    props.live || props.steps.some((step) => step.status === "running");
  const shown = working || open;
  return (
    <div className={cx("ac-steps", working && "ac-steps-live")}>
      <button
        type="button"
        className="ac-steps-toggle"
        aria-expanded={shown}
        disabled={working}
        onClick={() => setOpen((value) => !value)}
      >
        {working ? (
          <Loader2 size={14} className="ac-spin" aria-hidden="true" />
        ) : (
          <ChevronRight
            size={14}
            aria-hidden="true"
            className={cx("ac-think-chevron", open && "ac-think-chevron-open")}
          />
        )}
        <span className={cx(working && "ac-shimmer")}>
          {working ? "Sieht nach …" : stepsLabel(props.steps)}
        </span>
      </button>
      {shown ? <StepList steps={props.steps} /> : null}
    </div>
  );
});

/** Edited fields as typed; converted back to the original types on approval. */
type Edits = Record<string, string>;

/** The input with the person's edits, in the types the tool expects. */
export function applyEdits(
  original: Record<string, unknown>,
  edits: Edits | undefined,
): Record<string, unknown> {
  if (!edits) return original;
  const next: Record<string, unknown> = { ...original };
  for (const [key, typed] of Object.entries(edits)) {
    const before = original[key];
    if (typeof before === "string") next[key] = typed;
    else if (typeof before === "boolean") next[key] = typed === "true";
    else if (typeof before === "number") {
      const value = Number(typed.replace(",", "."));
      next[key] = typed.trim() && Number.isFinite(value) ? value : before;
    }
  }
  return next;
}

/** A date in words, so a wrong day is easy to see. */
function DateHint(props: { value: string }) {
  const text = readableDate(props.value);
  return text ? <p className="ac-arg-hint">{text}</p> : null;
}

const KIND_ICON = {
  mail: Mail,
  event: CalendarDays,
  file: FileText,
  other: null,
};

function KindIcon(props: { action: ToolActionView }) {
  const Icon = KIND_ICON[actionKind(props.action.arguments)];
  return Icon ? (
    <Icon size={15} className="ac-card-kind" aria-hidden="true" />
  ) : null;
}

/** Rows for a text whose long lines wrap, where the field cannot grow itself. */
const rowsFor = (text: string) =>
  Math.min(
    12,
    Math.max(
      3,
      text
        .split("\n")
        .reduce(
          (rows, line) => rows + Math.max(1, Math.ceil(line.length / 72)),
          0,
        ),
    ),
  );

function ActionArguments(props: {
  action: ToolActionView;
  editable: boolean;
  edits: Edits | undefined;
  onEdit: (key: string, value: string) => void;
}) {
  const entries = Object.entries(props.action.arguments);
  if (!entries.length) return null;
  const labels = fieldLabels(entries.map(([key]) => key));
  return (
    <dl className="ac-args">
      {entries.map(([key, value]) => {
        const id = `arg-${props.action.id}-${key}`;
        const typed = props.edits?.[key];
        if (props.editable && typeof value === "string") {
          const text = typed ?? value;
          const long = value.length > 72 || value.includes("\n");
          return (
            <div key={key} className="ac-arg">
              <dt>
                <label htmlFor={id} title={key}>
                  {labels[key]}
                </label>
              </dt>
              <dd>
                {long ? (
                  <textarea
                    id={id}
                    value={text}
                    rows={rowsFor(text)}
                    onChange={(event) => props.onEdit(key, event.target.value)}
                  />
                ) : (
                  <input
                    id={id}
                    type="text"
                    value={text}
                    onChange={(event) => props.onEdit(key, event.target.value)}
                  />
                )}
                <DateHint value={text} />
              </dd>
            </div>
          );
        }
        if (props.editable && typeof value === "number") {
          return (
            <div key={key} className="ac-arg">
              <dt>
                <label htmlFor={id} title={key}>
                  {labels[key]}
                </label>
              </dt>
              <dd>
                <input
                  id={id}
                  type="text"
                  inputMode="decimal"
                  value={typed ?? String(value)}
                  onChange={(event) => props.onEdit(key, event.target.value)}
                />
              </dd>
            </div>
          );
        }
        if (props.editable && typeof value === "boolean") {
          const checked = (typed ?? String(value)) === "true";
          return (
            <div key={key} className="ac-arg ac-arg-flag">
              <dt>
                <label htmlFor={id} title={key}>
                  {labels[key]}
                </label>
              </dt>
              <dd>
                <input
                  id={id}
                  type="checkbox"
                  checked={checked}
                  onChange={(event) =>
                    props.onEdit(key, String(event.target.checked))
                  }
                />
              </dd>
            </div>
          );
        }
        return (
          <div key={key} className="ac-arg">
            <dt title={key}>{labels[key]}</dt>
            <dd>
              {typeof value === "string" ? (
                <>
                  <span className="ac-arg-text">{value}</span>
                  <DateHint value={value} />
                </>
              ) : typeof value === "boolean" ? (
                <span className="ac-arg-text">{value ? "Ja" : "Nein"}</span>
              ) : (
                <pre className="ac-arg-json">
                  {JSON.stringify(value, null, 2)}
                </pre>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function cardTitle(bundle: ToolBundleView) {
  const total = bundle.actions.length;
  if (bundle.status === "pending" && bundle.othersCard)
    return total === 1
      ? "Eine Aktion wartet auf Freigabe"
      : `${total} Aktionen warten auf Freigabe`;
  if (bundle.status === "pending")
    return total === 1
      ? "Eine Aktion wartet auf deine Freigabe"
      : `${total} Aktionen warten auf deine Freigabe`;
  if (bundle.status === "held") return "Geht gleich raus";
  if (bundle.status === "running") return "Wird ausgeführt …";
  const done = bundle.actions.filter(
    (action) => action.status === "done",
  ).length;
  if (bundle.actions.every((action) => action.status === "denied"))
    return "Verworfen";
  if (done === total) return total === 1 ? "Ausgeführt" : "Alle ausgeführt";
  return `${done} von ${total} ausgeführt`;
}

/** How long an approval can be taken back (WORK_LIMITS.holdMs on the server). */
const HOLD_SECONDS = 10;

/** The seconds in which nothing has run yet, with the way back. */
function HoldNotice(props: {
  onUndo: () => Promise<boolean>;
  onOver: () => void;
}) {
  const [left, setLeft] = useState(HOLD_SECONDS);
  const [undoing, setUndoing] = useState(false);
  const [failed, setFailed] = useState(false);
  const over = useRef(props.onOver);
  useEffect(() => {
    over.current = props.onOver;
  });
  useEffect(() => {
    // Against the clock: a phone in the background skips ticks.
    const end = Date.now() + HOLD_SECONDS * 1000;
    const timer = setInterval(() => {
      const seconds = Math.ceil((end - Date.now()) / 1000);
      setLeft(Math.max(0, seconds));
      if (seconds > 0) return;
      clearInterval(timer);
      over.current();
    }, 250);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="ac-hold">
      <p className="ac-tool-status" role="status">
        <span className="sr-only">
          Wird in {HOLD_SECONDS} Sekunden ausgeführt. Bis dahin kannst du es
          zurücknehmen.
        </span>
        <span aria-hidden="true">Noch {left} s</span>
      </p>
      <button
        type="button"
        className="ac-tool-deny"
        disabled={undoing}
        onClick={async () => {
          setUndoing(true);
          setFailed(false);
          if (await props.onUndo()) return;
          setFailed(true);
          setUndoing(false);
        }}
      >
        Rückgängig
      </button>
      {failed ? (
        <p className="ac-card-error" role="alert">
          Das Zurücknehmen hat nicht geklappt. Versuch es noch einmal.
        </p>
      ) : null}
    </div>
  );
}

/**
 * The card of actions a bot planned for one message. Nothing on it has run;
 * the person picks the ones they want, can correct their input, and each
 * approved action runs once.
 */
export function ToolBundleCard(props: {
  bundle: ToolBundleView;
  disabled: boolean;
  onDecide: (decisions: ToolDecisionInput[]) => void;
  /** Take the approval back; false when that did not get through. */
  onUndo: () => Promise<boolean>;
  /** The seconds to take it back are over. */
  onHoldOver: () => void;
}) {
  const { bundle } = props;
  const waiting = bundle.status === "pending";
  const held = bundle.status === "held";
  // Only the person who gave the task decides: it is their connection.
  const pending = waiting && !bundle.othersCard;
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set());
  const [edits, setEdits] = useState<Record<string, Edits>>({});
  const chosen = bundle.actions.filter((action) => !skipped.has(action.id));
  const several = bundle.actions.length > 1;

  const decide = (approveChosen: boolean) =>
    props.onDecide(
      bundle.actions.map((action) => {
        const approve = approveChosen && !skipped.has(action.id);
        const edited = edits[action.id];
        return {
          id: action.id,
          approve,
          ...(approve && edited
            ? { arguments: applyEdits(action.arguments, edited) }
            : {}),
        };
      }),
    );

  const toggle = (id: string) =>
    setSkipped((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section
      className={cx("ac-card", `ac-card-${bundle.status}`)}
      aria-label="Freigabe"
    >
      <p className="ac-card-title">
        <Wrench size={14} aria-hidden="true" /> {cardTitle(bundle)}
      </p>
      {bundle.steps.length ? (
        <div className="ac-card-steps">
          <p className="ac-card-subtitle">{stepsLabel(bundle.steps)}</p>
          <StepList steps={bundle.steps} />
        </div>
      ) : null}
      <ol className="ac-card-actions">
        {bundle.actions.map((action) => {
          const off = pending && skipped.has(action.id);
          const checkId = `pick-${action.id}`;
          return (
            <li
              key={action.id}
              className={cx("ac-card-action", off && "ac-card-action-off")}
            >
              <div className="ac-card-action-head">
                {pending && several ? (
                  <input
                    id={checkId}
                    type="checkbox"
                    className="ac-card-pick"
                    checked={!off}
                    disabled={props.disabled}
                    onChange={() => toggle(action.id)}
                  />
                ) : null}
                <KindIcon action={action} />
                {pending && several ? (
                  <label htmlFor={checkId} className="ac-card-action-label">
                    {action.label}
                  </label>
                ) : (
                  <span className="ac-card-action-label">{action.label}</span>
                )}
                {waiting || (held && action.status === "pending") ? null : (
                  <span
                    className={cx(
                      "ac-card-status",
                      `ac-card-status-${action.status}`,
                    )}
                  >
                    {action.status === "running" ? (
                      <Loader2
                        size={12}
                        className="ac-spin"
                        aria-hidden="true"
                      />
                    ) : null}
                    {ACTION_STATUS[action.status]}
                  </span>
                )}
              </div>
              {action.reason ? (
                <p className="ac-tool-reason">{action.reason}</p>
              ) : null}
              {off ? null : (
                <ActionArguments
                  action={action}
                  editable={pending && !props.disabled}
                  edits={edits[action.id]}
                  onEdit={(key, value) =>
                    setEdits((current) => ({
                      ...current,
                      [action.id]: { ...current[action.id], [key]: value },
                    }))
                  }
                />
              )}
              {action.status === "failed" && action.error ? (
                <p className="ac-card-error">{action.error}</p>
              ) : null}
            </li>
          );
        })}
      </ol>
      {pending ? (
        <div className="ac-tool-actions">
          <button
            type="button"
            className="ac-tool-approve"
            disabled={props.disabled || !chosen.length}
            onClick={() => decide(true)}
          >
            {several
              ? `${chosen.length} von ${bundle.actions.length} ausführen`
              : "Ausführen"}
          </button>
          <button
            type="button"
            className="ac-tool-deny"
            disabled={props.disabled}
            onClick={() => decide(false)}
          >
            Verwerfen
          </button>
        </div>
      ) : null}
      {waiting && !pending ? (
        <p className="ac-tool-status">
          Das entscheidet die Person, die den Auftrag gegeben hat.
        </p>
      ) : null}
      {held && !bundle.othersCard ? (
        <HoldNotice onUndo={props.onUndo} onOver={props.onHoldOver} />
      ) : null}
      {bundle.status === "running" ? (
        <p className="ac-tool-status" role="status">
          Die freigegebenen Aktionen laufen. Danach antwortet der Bot.
        </p>
      ) : null}
    </section>
  );
}

const REQUEST_STATUS: Record<ToolRequestView["status"], string> = {
  pending: "Wartet auf deine Freigabe",
  running: "Läuft …",
  done: "Ausgeführt",
  failed: "Fehlgeschlagen",
  denied: "Abgelehnt",
};

/** The card for a single call, on messages from before the bundled card. */
export function ToolRequestCard(props: {
  request: ToolRequestView;
  disabled: boolean;
  onDecide: (approve: boolean) => void;
}) {
  const { request } = props;
  const args = JSON.stringify(request.arguments, null, 2);
  return (
    <section className="ac-tool-request" aria-label="Werkzeug-Anfrage">
      <p className="ac-tool-title">
        <Wrench size={14} aria-hidden="true" /> {request.label}
      </p>
      {request.reason ? (
        <p className="ac-tool-reason">{request.reason}</p>
      ) : null}
      {args !== "{}" ? <pre className="ac-tool-args">{args}</pre> : null}
      {request.status === "pending" ? (
        <div className="ac-tool-actions">
          <button
            type="button"
            className="ac-tool-approve"
            disabled={props.disabled}
            onClick={() => props.onDecide(true)}
          >
            Freigeben
          </button>
          <button
            type="button"
            className="ac-tool-deny"
            disabled={props.disabled}
            onClick={() => props.onDecide(false)}
          >
            Ablehnen
          </button>
        </div>
      ) : (
        <p
          className={cx("ac-tool-status", `ac-tool-${request.status}`)}
          role="status"
        >
          {REQUEST_STATUS[request.status]}
          {request.status === "failed" && request.error
            ? `: ${request.error}`
            : ""}
        </p>
      )}
    </section>
  );
}
