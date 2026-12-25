"use client";

import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import {
  answerCount,
  authorName,
  clockLabel,
  dayOf,
} from "@/lib/teams/channel-words";
import { Button } from "../../ui/button";
import { IconButton } from "../../ui/icon-button";
import { Composer } from "./composer";
import { firstNew, fromOthers, rowsOf, type ThreadState } from "./flow";
import { usePeople } from "./hub";
import type { FieldHandle } from "./mention-field";
import {
  Message,
  type MessageActions,
  type MessageMenuHandle,
  type Placed,
} from "./message";
import { MessageList, type ListHandle } from "./message-list";
import type { May } from "./offers";
import { UnsentMessages, type UnsentActions } from "./unsent-message";
import type { Unsent } from "./unsent";
import type { Paging, Side } from "./use-room";

/** The answers to one message, beside the channel or in front of it. */
export function Thread({
  thread,
  channelName,
  linked,
  quiet,
  waiting,
  paging,
  may,
  editing,
  menu,
  actions,
  unsent,
  onPage,
  onSend,
  onReload,
  onClose,
}: {
  thread: ThreadState;
  channelName: string;
  /** The answer a link leads to. */
  linked: string | null;
  /** It opened by itself: whoever is writing goes on where they are. */
  quiet: boolean;
  waiting: Unsent[];
  paging: Paging;
  may: May;
  editing: Placed | null;
  menu: MessageMenuHandle;
  actions: MessageActions;
  unsent: UnsentActions;
  onPage: (side: Side) => void;
  onSend: (body: string) => void;
  onReload: () => void;
  onClose: () => void;
}) {
  const { members, me } = usePeople();
  const list = useRef<ListHandle>(null);
  const field = useRef<FieldHandle>(null);
  const close = useRef<HTMLButtonElement>(null);
  const { id, above, messages, mark, state } = thread;
  const rows = useMemo(() => {
    const all = rowsOf(messages, mark, me.userId);
    // The day of the first answer is only news when it is another one.
    const same =
      above && all[0]?.kind === "day" && all[0].day === dayOf(above.createdAt);
    return same ? all.slice(1) : all;
  }, [messages, mark, me.userId, above]);
  const answers = above?.thread?.answers ?? 0;
  const heard = messages.findLast((one) => fromOthers(one, me.userId));

  // Whoever opens a thread wants to read or to answer. A keyboard that covers
  // half of the screen is not opened for that.
  useEffect(() => {
    if (quiet) return;
    if (field.current && window.matchMedia("(pointer: fine)").matches)
      field.current.focus();
    else close.current?.focus();
  }, [id, quiet]);
  useLayoutEffect(() => {
    if (state !== "ready") return;
    if (!linked || !list.current?.show(linked)) list.current?.showNews();
  }, [id, state, linked]);

  const props = { inThread: true, may, menu, actions };
  return (
    <aside
      className="channel-thread"
      aria-label="Faden"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
      }}
    >
      <header className="channel-head">
        <div className="channel-head-text">
          <h2>Faden</h2>
          <p className="subtle truncate">{channelName}</p>
        </div>
        <IconButton
          ref={close}
          label="Faden schließen"
          icon={X}
          tooltip={false}
          onClick={onClose}
        />
      </header>
      {state === "ready" ? (
        <MessageList
          ref={list}
          inThread
          label="Nachrichten im Faden"
          rows={rows}
          sent={waiting.length}
          earlier={thread.earlier}
          later={false}
          paging={paging}
          news={Boolean(firstNew(messages, mark, me.userId))}
          onPage={onPage}
          onEnd={() => list.current?.toEnd()}
          top={
            above ? (
              <>
                <Message
                  {...props}
                  message={above}
                  head
                  editing={editing?.inThread && editing.message.id === above.id}
                />
                <li className="channel-day">
                  <h3>
                    {answers
                      ? answerCount(answers)
                      : rows.length + waiting.length
                        ? "Antworten"
                        : "Noch keine Antwort"}
                  </h3>
                </li>
              </>
            ) : null
          }
          render={(message, head) => (
            <Message
              {...props}
              message={message}
              head={head}
              shown={message.id === linked}
              editing={editing?.message.id === message.id}
            />
          )}
        >
          <UnsentMessages
            waiting={waiting}
            last={messages.at(-1) ?? null}
            actions={unsent}
          />
        </MessageList>
      ) : (
        <div className="channel-note">
          {state === "loading" ? (
            <p className="subtle" role="status">
              Der Faden wird geladen …
            </p>
          ) : state === "gone" ? (
            <p>Diese Nachricht gibt es nicht mehr.</p>
          ) : (
            <>
              <p>Der Faden konnte nicht geladen werden.</p>
              <Button size="sm" onClick={onReload}>
                Noch einmal versuchen
              </Button>
            </>
          )}
        </div>
      )}
      <p className="sr-only" role="status">
        {heard
          ? `Antwort von ${authorName(heard, members)}, ${clockLabel(heard.createdAt)}`
          : ""}
      </p>
      {may.write && state !== "gone" ? (
        <Composer
          ref={field}
          place={id}
          label="Antwort im Faden"
          placeholder="Im Faden antworten"
          onSend={onSend}
        />
      ) : null}
    </aside>
  );
}
