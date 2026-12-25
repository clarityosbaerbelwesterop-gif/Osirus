"use client";

import { useEffect } from "react";
import type { ChannelView } from "@/lib/teams/channel-types";
import { useHub } from "./hub";
import type { Room } from "./use-room";
import { useVisible } from "./use-visible";

/**
 * Tells the server what was seen: the channel once its end is in view, and
 * a thread that is open when there was something new in it.
 */
export function useReading({
  room,
  channel,
  atEnd,
  isReading,
}: {
  room: Room;
  channel: ChannelView;
  atEnd: boolean;
  isReading: () => boolean;
}) {
  const { clear, watch } = useHub();
  const visible = useVisible();
  const { state, read } = room;
  const { id, mentions } = channel;
  const { thread } = state;

  useEffect(() => {
    // The thread is looked at, too: closing it may uncover the channel.
    if (!state.unread || !visible || !atEnd || !isReading()) return;
    void read(null).then((answer) => {
      if (answer.ok) clear(id);
      if (mentions) watch.soon(true);
    });
  }, [
    state.unread,
    thread,
    visible,
    atEnd,
    isReading,
    read,
    clear,
    watch,
    id,
    mentions,
  ]);

  const open = thread?.state === "ready" ? thread.id : null;
  const news = state.answered.some((one) => one.above.id === open);
  useEffect(() => {
    if (!open || !visible || !(news || mentions)) return;
    void read(open).then(() => watch.soon(true));
  }, [open, visible, news, mentions, read, watch]);
}
