"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type {
  MessageView,
  PageView,
  RoomView,
} from "@/lib/teams/channel-types";
import { teamRequest } from "../request";
import { opened, step } from "./flow";
import { useHub, usePeople } from "./hub";
import { discard, send, useUnsent, type Unsent } from "./unsent";

export type Side = "earlier" | "later";
export type Paging = Record<Side, "idle" | "loading" | "failed">;
const IDLE: Paging = { earlier: "idle", later: "idle" };

type Messages = { messages: MessageView[] };

/** The channel that is open: what it shows, and everything done in it. */
export function useRoom(initial: RoomView, isReading: () => boolean) {
  const { owner, watch } = useHub();
  const { me } = usePeople();
  const { channelId } = initial;
  const { userId } = me;
  const [state, dispatch] = useReducer(
    step,
    { room: initial, me: userId },
    opened,
  );
  const [paging, setPaging] = useState(IDLE);
  const [threadPaging, setThreadPaging] = useState(IDLE);
  const unsent = useUnsent(owner);

  // What the requests below look at when they are made.
  const now = useRef(state);
  const loading = useRef(new Set<string>());
  useEffect(() => {
    now.current = state;
  });
  /** Somebody looked away: what comes first after that is new to them. */
  const returning = useRef(false);

  const path = `/api/teams/channels/${channelId}`;

  const openThread = useCallback(
    async (id: string) => {
      dispatch({ type: "thread_opened", id });
      setThreadPaging(IDLE);
      const answer = await teamRequest<PageView & { above: MessageView }>(
        `${path}/threads/${id}`,
        "GET",
      );
      if (answer.ok) {
        const { above, ...page } = answer.body;
        return dispatch({ type: "thread_loaded", above, page });
      }
      const gone = ["no_message", "no_channel"].includes(answer.error);
      dispatch({
        type: "thread_missing",
        id,
        state: gone ? "gone" : "failed",
      });
    },
    [path],
  );
  const closeThread = useCallback(
    () => dispatch({ type: "thread_closed" }),
    [],
  );

  /** The end of the channel, read anew. */
  const restart = useCallback(async () => {
    const answer = await teamRequest<RoomView>(`${path}/messages`, "GET");
    if (!answer.ok) return false;
    dispatch({ type: "restarted", room: answer.body, me: userId });
    setPaging(IDLE);
    return true;
  }, [path, userId]);

  useEffect(
    () =>
      watch.open({
        channelId,
        rev: now.current.rev,
        take: (changes) => {
          const back = returning.current;
          returning.current = false;
          dispatch({
            type: "changes",
            changes,
            me: userId,
            reading: !back && isReading(),
            readingThread: !document.hidden,
          });
        },
        restart: async () => {
          const thread = now.current.thread?.id;
          if (!(await restart())) return false;
          if (thread) void openThread(thread);
          return true;
        },
      }),
    [watch, channelId, userId, isReading, restart, openThread],
  );

  useEffect(() => {
    const seen = () => {
      if (!document.hidden) return;
      // The line for new messages has done its work.
      if (isReading()) dispatch({ type: "seen" });
      returning.current = true;
    };
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [isReading]);

  /** The page before or after, in the channel or in the open thread. */
  const page = useCallback(
    async (side: Side, thread: string | null = null) => {
      const from = thread ? now.current.thread : now.current;
      const edge =
        side === "earlier" ? from?.messages[0] : from?.messages.at(-1);
      const key = `${thread ?? ""}${side}`;
      if (!edge || loading.current.has(key)) return;
      loading.current.add(key);
      const mark = (as: Paging[Side]) => {
        // Another thread may be open by the time an answer comes.
        if (thread && now.current.thread?.id !== thread) return;
        const set = thread ? setThreadPaging : setPaging;
        set((known) => ({ ...known, [side]: as }));
      };
      mark("loading");
      const query = `${side === "earlier" ? "before" : "after"}=${edge.position}`;
      const answer = await teamRequest<PageView>(
        thread
          ? `${path}/threads/${thread}?${query}`
          : `${path}/messages?${query}`,
        "GET",
      );
      loading.current.delete(key);
      mark(answer.ok ? "idle" : "failed");
      if (answer.ok)
        dispatch({
          type: "extended",
          thread,
          side,
          from: edge.position,
          page: answer.body,
        });
    },
    [path],
  );

  /** Go to where the new messages begin, further up than what is loaded. */
  const toNews = useCallback(async () => {
    const answer = await teamRequest<PageView>(
      `${path}/messages?after=${now.current.mark}`,
      "GET",
    );
    if (answer.ok) dispatch({ type: "moved", page: answer.body });
    return answer.ok;
  }, [path]);

  const take = useCallback(
    (messages: MessageView[]) => {
      dispatch({ type: "taken", messages });
      watch.soon();
    },
    [watch],
  );

  const post = useCallback(
    (message: Unsent, arrived?: (messages: MessageView[]) => void) => {
      // Whoever writes has seen what stands above.
      if (!message.threadId) dispatch({ type: "seen" });
      send(owner, message, (messages) => {
        take(messages);
        arrived?.(messages);
      });
    },
    [owner, take],
  );

  /** Change or delete a message. The sentence says why it did not work. */
  const write = useCallback(
    async (id: string, change: { body: string } | null) => {
      const answer = await teamRequest<Messages>(
        `/api/teams/messages/${id}`,
        change ? "PATCH" : "DELETE",
        change ?? undefined,
      );
      if (!answer.ok) return answer.message;
      take(answer.body.messages);
      return null;
    },
    [take],
  );

  /** Stop the AI while it writes, or have it try again. */
  const answer = useCallback(
    async (id: string, what: "stop" | "again") => {
      const done = await teamRequest<Messages>(
        `/api/teams/messages/${id}/answer`,
        what === "stop" ? "DELETE" : "POST",
      );
      if (!done.ok) return done.message;
      take(done.body.messages);
      return null;
    },
    [take],
  );

  const read = useCallback(
    async (threadId: string | null) => {
      dispatch(
        threadId ? { type: "thread_read", id: threadId } : { type: "read" },
      );
      return teamRequest(
        `${path}/read`,
        "POST",
        { to: now.current.rev, threadId },
        { keepalive: true },
      );
    },
    [path],
  );

  const keys = useMemo(
    () =>
      new Set(
        [...state.messages, ...(state.thread?.messages ?? [])].map(
          (one) => one.key,
        ),
      ),
    [state.messages, state.thread?.messages],
  );
  // It may have arrived although nobody heard of it: a line that broke.
  useEffect(() => {
    for (const one of unsent) if (keys.has(one.key)) discard(owner, one.key);
  }, [owner, unsent, keys]);
  const waiting = useMemo(
    () =>
      unsent.filter((one) => one.channelId === channelId && !keys.has(one.key)),
    [unsent, channelId, keys],
  );

  return {
    state,
    paging,
    threadPaging,
    /** Written here and not stored yet. */
    waiting,
    openThread,
    closeThread,
    restart,
    page,
    toNews,
    /** Messages as the server has just given them back. */
    take,
    post,
    write,
    answer,
    read,
    discard: useCallback((key: string) => discard(owner, key), [owner]),
  };
}

export type Room = ReturnType<typeof useRoom>;
