"use client";

import {
  ArrowRight,
  CalendarDays,
  Handshake,
  Mail,
  NotebookPen,
  PencilLine,
  Phone,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  UserPlus,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  ENTRY_LABEL,
  historyText,
  isWritten,
  type CustomerKind,
  type HistoryEntry,
  type HistoryKind,
  type HistoryPage,
} from "@/lib/teams/customer-types";
import { nameOf } from "@/lib/teams/task-types";
import { dayLabel, today, whenLabel } from "@/lib/teams/words";
import { Button } from "../../ui/button";
import { DeleteButton } from "../delete-button";
import { teamRequest } from "../request";

const SIGN: Record<HistoryKind, LucideIcon> = {
  note: NotebookPen,
  call: Phone,
  meeting: CalendarDays,
  email: Mail,
  created: Plus,
  edited: PencilLine,
  state: RefreshCw,
  owner: UserRound,
  contact_added: UserPlus,
  contact_deleted: Trash2,
  deal_created: Handshake,
  deal_edited: PencilLine,
  deal_phase: ArrowRight,
  deal_owner: UserRound,
  deal_deleted: Trash2,
};

/** Who did what with a customer, the latest first. */
export function CustomerHistory({
  customerId,
  kind,
  first,
  me,
  manages,
  now,
}: {
  customerId: string;
  kind: CustomerKind;
  /** The latest entries, as the server has them. */
  first: HistoryPage;
  me: string;
  /** May delete what others wrote. */
  manages: boolean;
  now: Date;
}) {
  // Older entries continue the page they were asked from. When that one has
  // changed they are gone, so that none is missing in between.
  const from = first.entries.at(-1)?.id ?? "";
  const [older, setOlder] = useState<HistoryPage & { from: string }>({
    from: "",
    entries: [],
    more: false,
  });
  const [gone, setGone] = useState<string[]>([]);
  // What was loaded is read on from its first entry.
  const [reached, setReached] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (reached)
      list.current?.querySelector<HTMLElement>("li[tabindex='-1']")?.focus();
  }, [reached]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const further = older.from === from ? older : null;
  const entries = [...first.entries, ...(further?.entries ?? [])].filter(
    (entry) => !gone.includes(entry.id),
  );
  const last = further?.entries.at(-1) ?? first.entries.at(-1);

  const load = async () => {
    if (!last) return;
    setLoading(true);
    setError(null);
    const page = await teamRequest<HistoryPage>(
      `/api/teams/customers/${customerId}/entries?day=${last.happenedOn}&position=${last.position}`,
      "GET",
    );
    setLoading(false);
    if (!page.ok) return setError(page.message);
    setOlder({
      from,
      entries: [...(further?.entries ?? []), ...page.body.entries],
      more: page.body.more,
    });
    setReached(page.body.entries[0]?.id ?? null);
  };

  return (
    <>
      <ol
        ref={list}
        className="team-history"
        aria-label="Verlauf, das Neueste zuerst"
      >
        {entries.map((entry) => (
          <Entry
            key={entry.id}
            entry={entry}
            kind={kind}
            now={now}
            reached={entry.id === reached}
            onDeleted={
              isWritten(entry.kind) && (manages || entry.actor.id === me)
                ? () => setGone((ids) => [...ids, entry.id])
                : undefined
            }
          />
        ))}
      </ol>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {(further ?? first).more ? (
        <div>
          <Button size="sm" disabled={loading} onClick={() => void load()}>
            Ältere Einträge laden
          </Button>
        </div>
      ) : null}
    </>
  );
}

function Entry({
  entry,
  kind,
  now,
  reached,
  onDeleted,
}: {
  entry: HistoryEntry;
  kind: CustomerKind;
  now: Date;
  /** Has the focus: the first of those just loaded. */
  reached: boolean;
  /** Given to whoever may delete it. */
  onDeleted?: () => void;
}) {
  const Icon = entry.fromAi ? Sparkles : SIGN[entry.kind];
  const written = isWritten(entry.kind) ? ENTRY_LABEL[entry.kind] : null;
  return (
    <li
      className="team-event customer-event"
      tabIndex={reached ? -1 : undefined}
    >
      <span
        className={`team-event-sign ${written ? "tone-accent" : "tone-muted"}`}
        aria-hidden="true"
      >
        <Icon size={14} />
      </span>
      <div className="team-comment">
        <p className="team-event-line wrap-anywhere">
          <strong>{nameOf(entry.actor)}</strong> {historyText(entry, kind)}{" "}
          <Moment of={entry} now={now} />
        </p>
        {entry.body ? (
          <p className="team-prose">
            {entry.kind === "deal_phase" ? `Grund: ${entry.body}` : entry.body}
          </p>
        ) : null}
      </div>
      {onDeleted ? (
        <DeleteButton
          path={`/api/teams/entries/${entry.id}`}
          label="Eintrag löschen"
          name={`${written}, ${dayLabel(entry.happenedOn, now)}`}
          title="Diesen Eintrag löschen?"
          small
          onDeleted={onDeleted}
        >
          Er verschwindet für alle im Team. Das lässt sich nicht rückgängig
          machen.
        </DeleteButton>
      ) : null}
    </li>
  );
}

/** The day it happened; with the time when it was written down that day. */
const Moment = ({ of, now }: { of: HistoryEntry; now: Date }) => {
  const sameDay = today(new Date(of.createdAt)) === of.happenedOn;
  return (
    <time
      className="team-event-time"
      dateTime={sameDay ? of.createdAt : of.happenedOn}
    >
      {sameDay ? whenLabel(of.createdAt, now) : dayLabel(of.happenedOn, now)}
    </time>
  );
};
