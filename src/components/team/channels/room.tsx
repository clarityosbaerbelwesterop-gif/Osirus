"use client";

import { Menu } from "@base-ui/react/menu";
import { MessagesSquare } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { plainLine, shortened } from "@/lib/teams/channel-text";
import type { ChannelView, RoomView } from "@/lib/teams/channel-types";
import { authorName, clockLabel } from "@/lib/teams/channel-words";
import { AI_NAME } from "@/lib/teams/mentions";
import { canWork } from "@/lib/teams/types";
import { Button } from "../../ui/button";
import { EmptyState } from "../../ui/empty-state";
import { Composer } from "./composer";
import {
  firstNew,
  fromOthers,
  newFurtherUp,
  rowsOf,
  worthTelling,
} from "./flow";
import { useHub, usePeople } from "./hub";
import { MakeTask } from "./make-task";
import type { FieldHandle } from "./mention-field";
import {
  Message,
  messageId,
  type MessageActions,
  type Placed,
} from "./message";
import { MessageList, type ListHandle } from "./message-list";
import { DeleteMessage, MessageMenu } from "./message-menu";
import type { May, Offer } from "./offers";
import { Recap } from "./recap";
import { RoomHeader } from "./room-header";
import { ReadOnly, RoomBar } from "./room-notes";
import { Thread } from "./thread";
import type { Unsent } from "./unsent";
import { UnsentMessages } from "./unsent-message";
import { useReading } from "./use-reading";
import { useRoom } from "./use-room";
import { useThreadAddress } from "./use-thread-address";

/** So much of a message names it in a line above the others. */
const NAMED_BY = 50;

const focusOn = (id: string, inThread: boolean) =>
  document
    .getElementById(messageId(id, inThread))
    ?.focus({ preventScroll: true });

/** The channel that is open: its messages, a thread, and where one writes. */
export function ChannelRoom({
  channel: given,
  room: initial,
}: {
  channel: ChannelView;
  room: RoomView;
}) {
  const { team, channels, over, behind } = useHub();
  const { members, me } = usePeople();
  // The list may be older than a channel that somebody just made.
  const channel = channels.find((one) => one.id === given.id) ?? given;
  const work = canWork(team) && over === null;
  const writable = work && !channel.archived;
  const may = useMemo<May>(() => ({ write: writable, work }), [writable, work]);

  const headingId = useId();
  const messages = useRef<HTMLElement>(null);
  const list = useRef<ListHandle>(null);
  const field = useRef<FieldHandle>(null);
  // On a narrow page an open thread stands in front of the channel.
  const isReading = useCallback(
    () =>
      !document.hidden &&
      Boolean(list.current?.atEnd()) &&
      messages.current !== null &&
      getComputedStyle(messages.current).visibility !== "hidden",
    [],
  );
  const room = useRoom(initial, isReading);
  const { state, waiting, openThread, closeThread } = room;
  const { thread } = state;

  // Where a link led to: a message, or an answer in a thread.
  const [target] = useState(initial.target);
  const linked = target === "gone" ? null : target;
  const address = useThreadAddress(linked?.threadId ?? null);
  useEffect(() => {
    if (address.open) void openThread(address.open);
    else closeThread();
  }, [address.open, openThread, closeThread]);

  const [atEnd, setAtEnd] = useState(!initial.later);
  useReading({ room, channel, atEnd, isReading });

  // At the message a link led to, else where the new ones begin.
  const [landings, setLandings] = useState(0);
  useLayoutEffect(() => {
    if (landings > 0) list.current?.toEnd();
    else if (linked && list.current?.show(linked.threadId ?? linked.id)) return;
    list.current?.showNews();
  }, [landings, linked]);
  const landAfter = async (loaded: Promise<boolean>) => {
    if (await loaded) setLandings((known) => known + 1);
  };
  useEffect(() => {
    if (linked || document.querySelector("[role$=dialog]")) return;
    // Not where a keyboard would cover half of the screen.
    if (window.matchMedia("(pointer: fine)").matches) field.current?.focus();
  }, [linked]);

  // Whoever closes a thread is back at the message it belongs to.
  const threadId = thread?.id ?? null;
  const left = useRef<string | null>(null);
  useEffect(() => {
    if (left.current && !threadId) focusOn(left.current, false);
    left.current = threadId;
  }, [threadId]);

  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  /** The thread that opened by itself, for the answer of the AI in it. */
  const [quiet, setQuiet] = useState<string | null>(null);
  const deliver = (message: Unsent) =>
    room.post(message, (arrived) => {
      const asked = arrived.find((one) => one.answer)?.threadId;
      const beside =
        messages.current &&
        getComputedStyle(messages.current).getPropertyValue("--beside");
      if (!asked || message.threadId || !here.current || !beside) return;
      setQuiet(asked);
      address.enter(asked, true);
    });
  const send = (body: string, inThread: string | null) => {
    deliver({
      key: crypto.randomUUID(),
      channelId: channel.id,
      threadId: inThread,
      body,
      createdAt: new Date().toISOString(),
      failed: null,
    });
    // One's own message stands at the end, wherever one was reading.
    if (!inThread && state.later) void landAfter(room.restart());
  };

  const [menu] = useState(() => Menu.createHandle<Placed>());
  const [editing, setEditing] = useState<Placed | null>(null);
  const [deleting, setDeleting] = useState<Placed | null>(null);
  const [making, setMaking] = useState<Placed | null>(null);
  const { write, answer } = room;
  const { enter } = address;
  const actions = useMemo<MessageActions>(
    () => ({
      openThread: (id) => {
        setQuiet(null);
        enter(id);
      },
      save: (id, body) => write(id, { body }),
      endEdit: ({ message, inThread }) => {
        setEditing(null);
        focusOn(message.id, inThread);
      },
      answer,
    }),
    [enter, write, answer],
  );
  const pick = (offer: Offer, at: Placed) => {
    if (offer === "thread") actions.openThread(at.message.id);
    else if (offer === "task") setMaking(at);
    else if (offer === "edit") setEditing(at);
    else setDeleting(at);
  };
  const unsent = { retry: deliver, discard: room.discard };

  const rows = useMemo(
    () => rowsOf(state.messages, state.mark, me.userId),
    [state.messages, state.mark, me.userId],
  );
  const news = new Set(state.answered.map((one) => one.above.id));
  const heard = state.messages.findLast((one) => fromOthers(one, me.userId));
  // Something new in a thread whose message is not on the page.
  const elsewhere = state.answered.find(
    ({ above }) => !state.messages.some((one) => one.id === above.id),
  )?.above;
  const empty = rows.length === 0 && waiting.length === 0 && !state.earlier;

  return (
    <div className="channel" data-thread={thread ? true : undefined}>
      <section
        ref={messages}
        className="channel-room"
        aria-labelledby={headingId}
      >
        <RoomHeader id={headingId} channel={channel}>
          <Recap
            channel={channel}
            after={state.mark}
            offered={work && worthTelling(state, me.userId)}
          />
        </RoomHeader>
        {writable ? (
          <button
            type="button"
            className="skip-link"
            onClick={() => field.current?.focus()}
          >
            Zum Schreibfeld
          </button>
        ) : null}
        {over !== null ? (
          <RoomBar
            action="Seite neu laden"
            onAction={() => window.location.reload()}
          >
            {over}
          </RoomBar>
        ) : behind ? (
          <RoomBar>
            Keine Verbindung. Neues erscheint, sobald sie wieder da ist.
          </RoomBar>
        ) : newFurtherUp(state) ? (
          <RoomBar
            action="Zum ersten neuen"
            onAction={() => void landAfter(room.toNews())}
          >
            Weiter oben stehen Nachrichten, die neu für dich sind.
          </RoomBar>
        ) : elsewhere ? (
          <RoomBar
            action="Ansehen"
            onAction={() => actions.openThread(elsewhere.id)}
          >
            {`Neues im Faden „${shortened(plainLine(elsewhere.body), NAMED_BY) || "Nachricht gelöscht"}“`}
          </RoomBar>
        ) : target === "gone" ? (
          <RoomBar>
            Die verlinkte Nachricht gibt es nicht mehr. Hier steht das Neueste.
          </RoomBar>
        ) : null}
        <MessageList
          ref={list}
          label={`Nachrichten in ${channel.name}`}
          rows={rows}
          sent={waiting.length}
          earlier={state.earlier}
          later={state.later}
          paging={room.paging}
          news={Boolean(firstNew(state.messages, state.mark, me.userId))}
          onPage={room.page}
          onEnd={() =>
            state.later ? void landAfter(room.restart()) : list.current?.toEnd()
          }
          onPlace={setAtEnd}
          top={
            empty ? (
              <li className="channel-empty">
                <EmptyState
                  icon={MessagesSquare}
                  title={`In „${channel.name}“ steht noch nichts`}
                  action={
                    writable ? (
                      <Button
                        variant="primary"
                        onClick={() => field.current?.focus()}
                      >
                        Erste Nachricht schreiben
                      </Button>
                    ) : null
                  }
                >
                  {`Hier sprecht ihr miteinander, alle im Team lesen mit. Mit „@${AI_NAME}“ fragst du die KI.`}
                </EmptyState>
              </li>
            ) : (
              <li className="channel-start subtle">
                {`Hier beginnt „${channel.name}“.`}
                {channel.purpose ? <p>{channel.purpose}</p> : null}
              </li>
            )
          }
          render={(message, head) => (
            <Message
              message={message}
              head={head}
              inThread={false}
              news={news.has(message.id)}
              shown={message.id === linked?.id}
              editing={!editing?.inThread && editing?.message.id === message.id}
              may={may}
              menu={menu}
              actions={actions}
            />
          )}
        >
          <UnsentMessages
            waiting={waiting.filter((one) => one.threadId === null)}
            last={state.messages.at(-1) ?? null}
            actions={unsent}
          />
        </MessageList>
        <p className="sr-only" role="status">
          {heard
            ? `Nachricht von ${authorName(heard, members)}, ${clockLabel(heard.createdAt)}`
            : ""}
        </p>
        {writable ? (
          <Composer
            ref={field}
            place={channel.id}
            label={`Nachricht an ${channel.name}`}
            placeholder="Nachricht schreiben"
            onSend={(body) => send(body, null)}
          />
        ) : (
          <ReadOnly channel={channel} />
        )}
      </section>
      {thread ? (
        <Thread
          key={thread.id}
          thread={thread}
          channelName={channel.name}
          linked={linked?.threadId === thread.id ? linked.id : null}
          quiet={quiet === thread.id}
          waiting={waiting.filter((one) => one.threadId === thread.id)}
          paging={room.threadPaging}
          may={may}
          editing={editing}
          menu={menu}
          actions={actions}
          unsent={unsent}
          onPage={(side) => void room.page(side, thread.id)}
          onSend={(body) => send(body, thread.id)}
          onReload={() => void openThread(thread.id)}
          onClose={address.leave}
        />
      ) : null}
      <MessageMenu menu={menu} may={may} onPick={pick} />
      <MakeTask
        at={making}
        onMade={room.take}
        onClose={() => setMaking(null)}
      />
      <DeleteMessage
        at={deleting}
        onDelete={(id) => write(id, null)}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}
