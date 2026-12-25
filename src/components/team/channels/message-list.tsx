"use client";

import { ArrowDown } from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type Ref,
} from "react";
import { dayTitle } from "@/lib/teams/channel-words";
import type { MessageView } from "@/lib/teams/channel-types";
import { Button } from "../../ui/button";
import type { Row } from "./flow";
import { usePeople } from "./hub";
import { messageId } from "./message";
import { useKeptPlace } from "./use-kept-place";
import type { Paging, Side } from "./use-room";

/** So far from an edge the next page is fetched: one does not wait for it. */
const AHEAD = 800;

export type ListHandle = {
  /** The newest message is in view. */
  atEnd: () => boolean;
  toEnd: () => void;
  /** Bring a message into view and the focus to it. False without it. */
  show: (id: string) => boolean;
  /** Bring the line "Neu" into view, when it is further up. */
  showNews: () => void;
};

/** Messages one scrolls through, of a channel or a thread, oldest first. */
export function MessageList({
  ref,
  label,
  inThread = false,
  rows,
  render,
  top,
  children,
  sent,
  earlier,
  later,
  paging,
  news,
  newsNote,
  onPage,
  onEnd,
  onPlace,
}: {
  ref?: Ref<ListHandle>;
  label: string;
  inThread?: boolean;
  rows: Row[];
  render: (message: MessageView, head: boolean) => ReactNode;
  /** Rows above the very first message. */
  top: ReactNode;
  /** Below the last one: what was written here and is not stored yet. */
  children?: ReactNode;
  /** How many of these there are: one more, and the end is what counts. */
  sent: number;
  earlier: boolean;
  later: boolean;
  paging: Paging;
  /** Something new stands further down. */
  news: boolean;
  /** Beside the line "Neu". */
  newsNote?: ReactNode;
  onPage: (side: Side) => void;
  /** To the newest message; it may have to be loaded first. */
  onEnd: () => void;
  onPlace?: (atEnd: boolean) => void;
}) {
  const { day } = usePeople();
  const { box, list, atEnd, take, toEnd, show, place } = useKeptPlace(later);

  useImperativeHandle(ref, () => ({
    atEnd: () => place.current.atEnd,
    toEnd,
    show: (id) => {
      const row = document.getElementById(messageId(id, inThread));
      if (!row || !list.current?.contains(row)) return false;
      show(row, "middle");
      row.focus({ preventScroll: true });
      return true;
    },
    showNews: () => {
      const line = list.current?.querySelector(".channel-news") ?? null;
      const from = box.current?.getBoundingClientRect().top ?? 0;
      if (line && line.getBoundingClientRect().top < from) show(line, "upper");
    },
  }));

  const load = useCallback(() => {
    const node = box.current;
    if (!node) return;
    const down = Math.abs(node.scrollTop);
    const up = node.scrollHeight - node.clientHeight - down;
    if (earlier && paging.earlier === "idle" && up < AHEAD) onPage("earlier");
    if (later && paging.later === "idle" && down < AHEAD) onPage("later");
  }, [box, earlier, later, paging, onPage]);
  // Also without scrolling: a short page may not fill a tall window.
  useEffect(load);
  useEffect(() => onPlace?.(atEnd), [atEnd, onPlace]);

  const before = useRef(sent);
  useLayoutEffect(() => {
    if (sent > before.current) toEnd();
    before.current = sent;
  }, [sent, toEnd]);

  /** Down to the line "Neu", so that nothing new is skipped; else to the end. */
  const down = () => {
    const line = list.current?.querySelector(".channel-news") ?? null;
    const edge = box.current?.getBoundingClientRect().bottom ?? 0;
    if (line && line.getBoundingClientRect().top > edge) show(line, "upper");
    else onEnd();
    // The button goes once the end is reached, and the focus with it.
    box.current?.focus({ preventScroll: true });
  };

  const more = (side: Side) => (
    <li className="channel-more">
      {paging[side] === "failed" ? (
        <Button size="sm" onClick={() => onPage(side)}>
          {side === "earlier"
            ? "Ältere Nachrichten laden"
            : "Weitere Nachrichten laden"}
        </Button>
      ) : (
        <span className="subtle">Wird geladen …</span>
      )}
    </li>
  );
  return (
    <div className="channel-scroll">
      <div
        ref={box}
        className="channel-box"
        role="region"
        aria-label={label}
        tabIndex={0}
        onScroll={() => {
          take();
          load();
        }}
      >
        <ol ref={list} className="channel-rows">
          {earlier ? more("earlier") : top}
          {rows.map((row) =>
            row.kind === "day" ? (
              <li key={row.key} className="channel-day">
                <h3>{dayTitle(row.day, day)}</h3>
              </li>
            ) : row.kind === "new" ? (
              <li key={row.key} className="channel-news">
                <span className="channel-news-word">Neu</span>
                {newsNote}
              </li>
            ) : (
              <Fragment key={row.key}>{render(row.message, row.head)}</Fragment>
            ),
          )}
          {later ? more("later") : children}
        </ol>
      </div>
      {atEnd ? null : (
        <Button
          className="channel-to-end"
          size="sm"
          variant={news ? "primary" : "secondary"}
          icon={ArrowDown}
          onClick={down}
        >
          {news ? "Neue Nachrichten" : "Zum Neuesten"}
        </Button>
      )}
    </div>
  );
}
