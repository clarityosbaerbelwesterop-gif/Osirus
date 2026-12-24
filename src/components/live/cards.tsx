"use client";

import {
  Check,
  CircleCheck,
  CircleHelp,
  CircleStop,
  ExternalLink,
  Hand as HandIcon,
  ListChecks,
  MessageCircleQuestion,
  RotateCcw,
  ShieldAlert,
  X,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import type { ApprovalCard as Card, LiveView } from "@/lib/live/view";
import { Button } from "../ui/button";
import { cx } from "../ui/cx";

// What waits for the person, one card at a time. Words of a page only ever
// appear as plain text in here.

function Frame({
  icon: Icon,
  over,
  title,
  tone,
  open,
  children,
}: {
  icon: LucideIcon;
  over: string;
  title: ReactNode;
  tone: "warning" | "accent" | "success" | "muted";
  /** It waits for a decision. */
  open?: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <article
      className={cx("approval lv-card", open && "approval-open")}
      aria-labelledby={id}
    >
      <header className="approval-head">
        <Icon size={18} aria-hidden="true" className={`tone-${tone}`} />
        <div className="approval-heading">
          <p className="overline">{over}</p>
          <h2 id={id} className="lv-card-title wrap-anywhere">
            {title}
          </h2>
        </div>
      </header>
      {children}
    </article>
  );
}

/** A second tap meant for the card before must not decide on this one. */
function useArmed() {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), 450);
    return () => clearTimeout(timer);
  }, []);
  return armed;
}

export function ApprovalCard({
  card,
  busy,
  onDecide,
}: {
  card: Card;
  busy: boolean;
  onDecide: (allowed: boolean) => void;
}) {
  const ready = useArmed() && !busy;
  const facts = [
    { label: "Seite", value: card.page },
    ...(card.beside ? [{ label: "Daneben", value: card.beside }] : []),
    ...(card.recipient ? [{ label: "Geht an", value: card.recipient }] : []),
    ...card.fields,
  ];
  return (
    <Frame
      icon={ShieldAlert}
      tone="warning"
      over="Freigabe nötig"
      title={card.deed}
      open
    >
      <p className="lv-card-text">{card.outcome}</p>
      <dl className="approval-facts lv-facts">
        {facts.map(({ label, value }, at) => (
          <div key={at}>
            <dt className="wrap-anywhere">{label}</dt>
            <dd className="wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      <footer className="approval-actions">
        <Button icon={X} disabled={!ready} onClick={() => onDecide(false)}>
          Ablehnen
        </Button>
        <Button
          variant="primary"
          icon={Check}
          disabled={!ready}
          onClick={() => onDecide(true)}
        >
          Freigeben
        </Button>
      </footer>
    </Frame>
  );
}

export function QuestionCard({
  text,
  busy,
  onRetry,
}: {
  text: string;
  busy: boolean;
  /** Set when there is nothing to answer, only to try again. */
  onRetry?: () => void;
}) {
  return (
    <Frame
      icon={MessageCircleQuestion}
      tone="accent"
      over={onRetry ? "Kurze Pause" : "Osirus fragt"}
      title={text}
      open
    >
      {onRetry ? (
        <footer className="approval-actions">
          <Button
            variant="primary"
            icon={RotateCcw}
            disabled={busy}
            onClick={onRetry}
          >
            Noch einmal versuchen
          </Button>
        </footer>
      ) : (
        <p className="lv-card-text">Antworte unten im Feld.</p>
      )}
    </Frame>
  );
}

export function HandoverCard({
  text,
  busy,
  onTake,
}: {
  text: string;
  busy: boolean;
  onTake: () => void;
}) {
  return (
    <Frame icon={HandIcon} tone="warning" over="Du bist dran" title={text} open>
      <footer className="approval-actions">
        <Button
          variant="primary"
          icon={HandIcon}
          disabled={busy}
          onClick={onTake}
        >
          Ich übernehme
        </Button>
      </footer>
    </Frame>
  );
}

/** The page asks in a window of its own; it was answered with no. */
export function PageQuestion({
  text,
  onAnswer,
}: {
  text: string;
  onAnswer: (yes: boolean) => void;
}) {
  const ready = useArmed();
  return (
    <Frame
      icon={CircleHelp}
      tone="warning"
      over="Die Seite fragt"
      title={text}
      open
    >
      <footer className="approval-actions">
        <Button disabled={!ready} onClick={() => onAnswer(false)}>
          Nein
        </Button>
        <Button
          variant="primary"
          disabled={!ready}
          onClick={() => onAnswer(true)}
        >
          Ja
        </Button>
      </footer>
    </Frame>
  );
}

export function Choices({
  options,
  onPick,
}: {
  options: string[];
  onPick: (option: string | null) => void;
}) {
  return (
    <Frame icon={ListChecks} tone="accent" over="Liste" title="Was wählst du?">
      <ul className="lv-choices">
        {options.map((option, at) => (
          <li key={at}>
            <button type="button" onClick={() => onPick(option)}>
              {option || "(leer)"}
            </button>
          </li>
        ))}
      </ul>
      <footer className="approval-actions">
        <Button variant="ghost" onClick={() => onPick(null)}>
          Nichts wählen
        </Button>
      </footer>
    </Frame>
  );
}

export function ResultCard({
  result,
}: {
  result: NonNullable<LiveView["result"]>;
}) {
  return (
    <Frame icon={CircleCheck} tone="success" over="Fertig" title="Ergebnis">
      <p className="lv-result wrap-anywhere">{result.text}</p>
      {result.url ? (
        <a
          className="lv-result-link"
          href={result.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink size={14} aria-hidden="true" />
          Seite selbst öffnen
        </a>
      ) : null}
    </Frame>
  );
}

export function EndCard({ text }: { text: string }) {
  return (
    <Frame icon={CircleStop} tone="muted" over="Beendet" title={text}></Frame>
  );
}
