"use client";

import type { Menu } from "@base-ui/react/menu";
import { Menu as MenuParts } from "@base-ui/react/menu";
import { Ellipsis, MessageSquareReply, RotateCcw, Square } from "lucide-react";
import { memo, useState } from "react";
import {
  CHANNEL_LIMITS,
  type AnswerState,
  type MessageView,
  type ThreadView,
} from "@/lib/teams/channel-types";
import {
  answerCount,
  authorName,
  awayUntil,
  clockLabel,
  personName,
} from "@/lib/teams/channel-words";
import { AI_NAME } from "@/lib/teams/mentions";
import { dayLabel, initials, momentLabel, whenLabel } from "@/lib/teams/words";
import { OsirusMark } from "../../shell/osirus-mark";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { IconButton } from "../../ui/icon-button";
import { usePeople } from "./hub";
import { MentionField } from "./mention-field";
import { MessageText } from "./message-text";
import { offersFor, type May } from "./offers";
import { TaskLine } from "./task-line";

/** A message where it stands: the one above a thread is on the page twice. */
export type Placed = { message: MessageView; inThread: boolean };
export type MessageMenuHandle = Menu.Handle<Placed>;

export type MessageActions = {
  openThread: (id: string) => void;
  /** The sentence says why it did not work. */
  save: (id: string, body: string) => Promise<string | null>;
  endEdit: (at: Placed) => void;
  /** Stop the AI's answer, or have it try again. */
  answer: (id: string, what: "stop" | "again") => Promise<string | null>;
};

/** Stands below everything the AI has written. */
export const BY_AI = "Von der KI geschrieben. Prüfe Wichtiges nach.";

export const messageId = (id: string, inThread: boolean) =>
  `${inThread ? "t" : "m"}-${id}`;

type Props = {
  message: MessageView;
  /** With name and picture; without, it goes on from the one before. */
  head: boolean;
  inThread: boolean;
  /** Its thread has something new for the reader. */
  news?: boolean;
  /** A link led here. */
  shown?: boolean;
  editing?: boolean;
  may: May;
  menu: MessageMenuHandle;
  actions: MessageActions;
};

export const Message = memo(function Message({
  message,
  head,
  inThread,
  news,
  shown,
  editing,
  may,
  menu,
  actions,
}: Props) {
  const { members, names, me } = usePeople();
  const name = authorName(message, members);
  const time = clockLabel(message.createdAt);
  const offers = editing ? [] : offersFor(message, inThread, me, may);
  return (
    <li
      id={messageId(message.id, inThread)}
      className="channel-message"
      data-head={head || undefined}
      data-shown={shown || undefined}
      tabIndex={-1}
    >
      <Head
        head={head}
        name={name}
        authorId={message.answer ? null : message.authorId}
        ai={Boolean(message.answer)}
        createdAt={message.createdAt}
      />
      <div className="channel-message-body">
        {message.deleted ? (
          <p className="subtle">Nachricht gelöscht</p>
        ) : editing ? (
          <EditForm
            message={message}
            save={actions.save}
            onEnd={() => actions.endEdit({ message, inThread })}
          />
        ) : message.answer && message.answer !== "done" ? (
          <Unanswered
            id={message.id}
            state={message.answer}
            askedBy={message.authorId}
            actions={actions}
          />
        ) : (
          <>
            <MessageText
              text={message.body}
              names={message.answer ? undefined : names}
            />
            {message.answer ? (
              <p className="channel-aside">{BY_AI}</p>
            ) : message.edited ? (
              <p className="channel-aside">bearbeitet</p>
            ) : null}
          </>
        )}
        {message.task && !message.deleted ? (
          <TaskLine task={message.task} />
        ) : null}
        {message.thread && !inThread ? (
          <ThreadLine
            thread={message.thread}
            news={news}
            onOpen={() => actions.openThread(message.id)}
          />
        ) : null}
      </div>
      {offers.length ? (
        <div className="channel-tools">
          {offers.includes("thread") ? (
            <IconButton
              className="channel-reply"
              label={may.write ? "Im Faden antworten" : "Faden öffnen"}
              icon={MessageSquareReply}
              size="sm"
              // The menu beside it has the same: one stop for each message.
              tabIndex={-1}
              onClick={() => actions.openThread(message.id)}
            />
          ) : null}
          <MenuParts.Trigger
            handle={menu}
            payload={{ message, inThread }}
            className="icon-btn icon-btn-sm"
            aria-label={`Mehr zur Nachricht von ${name}, ${time}`}
          >
            <Ellipsis size={16} aria-hidden="true" />
          </MenuParts.Trigger>
        </div>
      ) : null}
    </li>
  );
});

/** Who wrote and when: in full, or for screen readers and on pointing at it. */
export function Head({
  head,
  name,
  authorId,
  ai,
  createdAt,
}: {
  head: boolean;
  name: string;
  authorId: string | null;
  ai?: boolean;
  createdAt: string;
}) {
  const { absences, day } = usePeople();
  const away = awayUntil(authorId, absences, day);
  const time = clockLabel(createdAt);
  if (!head)
    return (
      <p className="channel-side-time">
        <span className="sr-only">{`${name}, `}</span>
        <time dateTime={createdAt}>{time}</time>
      </p>
    );
  return (
    <>
      <span className="channel-picture" aria-hidden="true">
        {ai ? (
          <OsirusMark size={32} />
        ) : (
          <span className="avatar">{initials(name)}</span>
        )}
      </span>
      <p className="channel-message-head">
        <strong className="wrap-anywhere">{name}</strong>
        {ai ? <Badge tone="accent">KI</Badge> : null}
        {away ? (
          <Badge tone="warning">Abwesend bis {dayLabel(away)}</Badge>
        ) : null}
        <time dateTime={createdAt} title={momentLabel(createdAt)}>
          {time}
        </time>
      </p>
    </>
  );
}

function ThreadLine({
  thread,
  news,
  onOpen,
}: {
  thread: ThreadView;
  news?: boolean;
  onOpen: () => void;
}) {
  return (
    <button type="button" className="channel-thread-line" onClick={onOpen}>
      {thread.answers ? (
        <span>
          <strong>{answerCount(thread.answers)}</strong>
          {thread.lastAt ? (
            <span className="subtle">{` zuletzt ${whenLabel(thread.lastAt)}`}</span>
          ) : null}
        </span>
      ) : null}
      {thread.working ? <Writing /> : null}
      {thread.unanswered ? (
        <span className="tone-warning">{`${AI_NAME} konnte nicht antworten`}</span>
      ) : null}
      {news ? <Badge tone="accent">Neu</Badge> : null}
    </button>
  );
}

/** The AI is at work. */
export const Writing = ({ what = "schreibt" }: { what?: string }) => (
  <span className="channel-writing">
    <span className="channel-dots" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
    {`${AI_NAME} ${what}`}
  </span>
);

/** In place of an answer of the AI: that it is coming, or why it is not. */
function Unanswered({
  id,
  state,
  askedBy,
  actions,
}: {
  id: string;
  state: Exclude<AnswerState, "done">;
  askedBy: string | null;
  actions: MessageActions;
}) {
  const { members, me } = usePeople();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mine = askedBy === me.userId;
  const working = state === "working";
  const ask = async (what: "stop" | "again") => {
    setBusy(true);
    setError(await actions.answer(id, what));
    setBusy(false);
  };
  return (
    <div className="channel-answer-state">
      {state === "working" ? (
        <Writing />
      ) : (
        <p>{WHY[state](mine, personName(askedBy, members))}</p>
      )}
      {mine ? (
        <Button
          size="sm"
          icon={working ? Square : RotateCcw}
          disabled={busy}
          onClick={() => void ask(working ? "stop" : "again")}
        >
          {working ? "Stoppen" : "Noch einmal fragen"}
        </Button>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

const WHY: Record<
  Exclude<AnswerState, "working" | "done">,
  (mine: boolean, asker: string) => string
> = {
  stopped: (mine, asker) =>
    mine
      ? "Du hast die Antwort gestoppt."
      : `${asker} hat die Antwort gestoppt.`,
  // Only whoever asked learns that it was their budget.
  refused: () =>
    `Dein Kontingent ist aufgebraucht, darum hat ${AI_NAME} nicht geantwortet. Es füllt sich von selbst wieder auf, dann kannst du noch einmal fragen.`,
  failed: () => `${AI_NAME} konnte gerade nicht antworten.`,
};

function EditForm({
  message,
  save: store,
  onEnd: end,
}: {
  message: MessageView;
  save: MessageActions["save"];
  onEnd: () => void;
}) {
  const [text, setText] = useState(message.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const body = text.trim();
    if (busy || !body) return;
    if (body === message.body) return end();
    if (body.length > CHANNEL_LIMITS.message)
      return setError("Das ist zu lang. Kürze den Text etwas.");
    setBusy(true);
    const refused = await store(message.id, body);
    setBusy(false);
    if (refused) setError(refused);
    else end();
  };
  return (
    <form
      className="channel-edit"
      aria-label="Nachricht bearbeiten"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <MentionField
        focused
        label="Nachricht"
        value={text}
        onChange={setText}
        onEnter={() => void save()}
        onEscape={end}
      />
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row row-wrap">
        <Button
          type="submit"
          size="sm"
          variant="primary"
          disabled={busy || !text.trim()}
        >
          Speichern
        </Button>
        <Button size="sm" disabled={busy} onClick={end}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}
