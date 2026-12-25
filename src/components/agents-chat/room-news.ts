import { useEffect, useEffectEvent } from "react";

// A bot writes first now and then: its routine has a result, or the cloud
// agent it started is done. A room that stands open shows such a message by
// itself, without a reload.

const EVERY_MS = 30_000;

type Written = { id: string; role: string; content: string };

/**
 * What the thread has gained since the last message on the screen. Nothing
 * when that message is not a saved one: then the page is ahead of the thread
 * or in the middle of an answer, and only it knows what comes next.
 */
export function writtenSince<Message extends Written>(
  saved: readonly Message[],
  shown: readonly Written[],
): Message[] {
  const last = shown.at(-1);
  if (last?.role !== "assistant") return [];
  const at = saved.findLastIndex((message) => message.id === last.id);
  return at < 0 ? [] : saved.slice(at + 1);
}

/** Looks every half minute while the page is in front, and when it returns. */
export function useRoomNews<Message extends Written>(input: {
  /** The conversation on the screen; null while there is nothing to wait for. */
  sessionId: string | null;
  shown: readonly Written[];
  onNews: (messages: Message[]) => void;
}) {
  const { sessionId } = input;
  const show = useEffectEvent((saved: Message[]) => {
    const news = writtenSince(saved, input.shown);
    if (news.length) input.onNews(news);
  });
  useEffect(() => {
    if (!sessionId) return;
    const stop = new AbortController();
    const look = async () => {
      if (document.visibilityState !== "visible") return;
      const response = await fetch(`/api/chat/threads/${sessionId}`, {
        cache: "no-store",
        signal: stop.signal,
      }).catch(() => null);
      if (!response?.ok) return;
      const thread = (await response.json().catch(() => null)) as {
        messages?: Message[];
      } | null;
      if (!stop.signal.aborted && Array.isArray(thread?.messages))
        show(thread.messages);
    };
    const timer = window.setInterval(() => void look(), EVERY_MS);
    const onReturn = () => void look();
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      stop.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [sessionId]);
}
