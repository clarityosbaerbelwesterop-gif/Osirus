import type {
  ChangesView,
  MessageView,
  PageView,
  RoomView,
} from "@/lib/teams/channel-types";
import { dayOf } from "@/lib/teams/channel-words";

// An open channel as plain data: a stretch of messages without gaps, up to
// the newest or, after a jump, somewhere further up; where the new ones
// begin; and the thread that is open beside it.

/** Changed messages that are kept for a page still on its way. */
const MOST_LOOSE = 200;

export type Stretch = PageView & {
  /**
   * Newer versions of messages that are not in it. A page that is being
   * loaded may have been read before they changed.
   */
  loose: MessageView[];
};

export type ThreadState = Stretch & {
  id: string;
  /** The message the thread belongs to. */
  above: MessageView | null;
  /** Answers behind this position are new to the reader. */
  mark: number;
  state: "loading" | "ready" | "gone" | "failed";
};

/** A thread with something new in it, from its mark on. */
export type ThreadNews = { above: MessageView; mark: number };

export type RoomState = Stretch & {
  channelId: string;
  /** Everything that happened up to this number is known here. */
  rev: number;
  /** What stands behind this position is new to the reader. */
  mark: number;
  /** They were away when some of it was written. */
  wasAway: boolean;
  /** Others wrote something since the channel was last marked as read. */
  unread: boolean;
  /** Threads with something new, also those of messages further up. */
  answered: ThreadNews[];
  thread: ThreadState | null;
};

export type Step =
  /** What the server says is new. */
  | {
      type: "changes";
      changes: ChangesView;
      me: string;
      /** The reader sees the end of the channel, or of the open thread. */
      reading: boolean;
      readingThread: boolean;
    }
  /** Messages as they are after something was done here. */
  | { type: "taken"; messages: MessageView[] }
  /** The next page, before or after the one it was asked from. */
  | {
      type: "extended";
      thread: string | null;
      side: "earlier" | "later";
      from: number;
      page: PageView;
    }
  /** Read again: the end of the channel, or the place of a jump. */
  | { type: "restarted"; room: RoomView; me: string }
  | { type: "moved"; page: PageView }
  | { type: "thread_opened"; id: string }
  | { type: "thread_loaded"; above: MessageView; page: PageView }
  | { type: "thread_missing"; id: string; state: "gone" | "failed" }
  | { type: "thread_closed" }
  | { type: "thread_read"; id: string }
  | { type: "read" }
  /** Everything here was seen: the line for new messages goes. */
  | { type: "seen" };

const byPosition = (a: MessageView, b: MessageView) => a.position - b.position;

/** Somebody else's message that can be read. */
export const fromOthers = (one: MessageView, me: string) =>
  !one.deleted && (one.answer ? one.answer === "done" : one.authorId !== me);

/** The newest version of each, by id. */
function newest(...lists: (readonly MessageView[])[]) {
  const all = new Map<string, MessageView>();
  for (const one of lists.flat()) {
    const known = all.get(one.id);
    if (!known || one.changed > known.changed) all.set(one.id, one);
  }
  return all;
}

/** A stretch with what is new put in, as far as it belongs there. */
export function taken<T extends Stretch>(
  stretch: T,
  incoming: readonly MessageView[],
): T {
  if (!incoming.length) return stretch;
  const known = new Map(stretch.messages.map((one) => [one.id, one]));
  const first = stretch.messages[0]?.position ?? Infinity;
  const last = stretch.messages.at(-1)?.position ?? -Infinity;
  const outside: MessageView[] = [];
  let changed = false;
  for (const one of incoming) {
    const before = known.get(one.id);
    if (before ? one.changed <= before.changed : false) continue;
    if (
      !before &&
      ((stretch.earlier && one.position < first) ||
        (stretch.later && one.position > last))
    ) {
      outside.push(one);
      continue;
    }
    known.set(one.id, one);
    changed = true;
  }
  if (!changed && !outside.length) return stretch;
  return {
    ...stretch,
    messages: changed ? [...known.values()].sort(byPosition) : stretch.messages,
    loose: outside.length
      ? [...newest(stretch.loose, outside).values()].slice(-MOST_LOOSE)
      : stretch.loose,
  };
}

/** A stretch with the page before or after it. */
function extended<T extends Stretch>(
  stretch: T,
  side: "earlier" | "later",
  page: PageView,
): T {
  return taken(
    {
      ...stretch,
      [side]: page[side],
      messages: [...newest(stretch.messages, page.messages).values()].sort(
        byPosition,
      ),
      loose: [],
    },
    stretch.loose,
  );
}

const edge = (stretch: Stretch, side: "earlier" | "later") =>
  (side === "earlier" ? stretch.messages[0] : stretch.messages.at(-1))
    ?.position;

/** The first message that is new to the reader. */
export const firstNew = (
  messages: readonly MessageView[],
  mark: number,
  me: string,
) => messages.find((one) => one.position > mark && fromOthers(one, me));

/** Something new stands further up than what is loaded. */
export const newFurtherUp = (state: Stretch & { mark: number }) =>
  state.earlier && (edge(state, "earlier") ?? 0) > state.mark;

/** So many new messages are a lot to read. */
const A_LOT = 5;

/** A summary helps: after an absence, or when a lot is new. */
export function worthTelling(state: RoomState, me: string) {
  if (newFurtherUp(state)) return true;
  const fresh = state.messages.filter(
    (one) => one.position > state.mark && fromOthers(one, me),
  ).length;
  const answers = state.answered.some(
    ({ above }) => (above.thread?.last ?? 0) > state.mark,
  );
  return fresh >= A_LOT || (state.wasAway && (fresh > 0 || answers));
}

export function opened({
  room,
  me,
}: {
  room: RoomView;
  me: string;
}): RoomState {
  const { channelId, messages, earlier, later, rev, wasAway } = room;
  const mark = room.readTo;
  const stretch = { messages, earlier, later, loose: [] };
  return {
    ...stretch,
    channelId,
    rev,
    mark,
    wasAway,
    unread:
      firstNew(messages, mark, me) !== undefined ||
      room.answered.length > 0 ||
      newFurtherUp({ ...stretch, mark }),
    answered: room.answered.map((above) => ({ above, mark })),
    thread: null,
  };
}

export function step(state: RoomState, action: Step): RoomState {
  switch (action.type) {
    case "changes":
      return withChanges(state, action);
    case "taken":
      return withMessages(state, action.messages);
    case "extended": {
      const { thread, side, from, page } = action;
      if (thread === null)
        return edge(state, side) === from ? extended(state, side, page) : state;
      return state.thread?.id === thread && edge(state.thread, side) === from
        ? { ...state, thread: extended(state.thread, side, page) }
        : state;
    }
    case "restarted":
      return { ...opened(action), thread: state.thread };
    case "moved":
      return taken({ ...state, ...action.page, loose: [] }, state.loose);
    case "thread_opened": {
      const news = state.answered.find((one) => one.above.id === action.id);
      return {
        ...state,
        thread: {
          id: action.id,
          above:
            news?.above ??
            [...state.messages, ...state.loose].find(
              (one) => one.id === action.id,
            ) ??
            null,
          messages: [],
          // Whatever arrives before the thread itself is kept aside.
          earlier: true,
          later: false,
          loose: [],
          mark: news?.mark ?? state.rev,
          state: "loading",
        },
      };
    }
    case "thread_loaded": {
      const { thread } = state;
      if (thread?.id !== action.above.id) return state;
      const loaded = taken(
        { ...thread, ...action.page, loose: [] },
        thread.loose,
      );
      return {
        ...state,
        thread: {
          ...loaded,
          above: [...newest([action.above], above(thread)).values()][0]!,
          state: "ready",
        },
      };
    }
    case "thread_missing":
      return state.thread?.id === action.id
        ? { ...state, thread: { ...state.thread, state: action.state } }
        : state;
    case "thread_closed":
      return { ...state, thread: null };
    case "thread_read":
      return {
        ...state,
        answered: state.answered.filter((one) => one.above.id !== action.id),
      };
    case "read":
      return { ...state, unread: false };
    case "seen":
      return state.mark < state.rev ? { ...state, mark: state.rev } : state;
  }
}

const above = (thread: ThreadState) => (thread.above ? [thread.above] : []);

/** Newer versions of messages, wherever they are shown. */
function withMessages(
  state: RoomState,
  messages: readonly MessageView[],
): RoomState {
  const flow = messages.filter((one) => one.threadId === null);
  const { thread } = state;
  const newer = (one: MessageView) => newest([one], flow).get(one.id)!;
  return {
    ...taken(state, flow),
    answered: flow.length
      ? state.answered.map((one) => ({ ...one, above: newer(one.above) }))
      : state.answered,
    thread: thread && {
      ...taken(
        thread,
        messages.filter((one) => one.threadId === thread.id),
      ),
      above:
        (thread.above && newer(thread.above)) ??
        flow.find((one) => one.id === thread.id) ??
        null,
    },
  };
}

function withChanges(
  state: RoomState,
  { changes, me, reading, readingThread }: Step & { type: "changes" },
): RoomState {
  const { messages, rev } = changes;
  const fresh = messages.filter(
    (one) => one.position > state.rev && fromOthers(one, me),
  );
  const next = withMessages(state, messages);
  // The message above comes along with a new answer: its count changed.
  const answered = messages
    .filter(
      (one) =>
        fresh.some((answer) => answer.threadId === one.id) &&
        !next.answered.some((known) => known.above.id === one.id) &&
        !(readingThread && state.thread?.id === one.id),
    )
    .map((above) => ({ above, mark: state.rev }));
  // Seen as they arrive, unless the reader still has a line to go back to.
  const caughtUp = !firstNew(state.messages, state.mark, me);
  return {
    ...next,
    rev: Math.max(state.rev, rev),
    mark: reading && caughtUp ? Math.max(state.mark, rev) : state.mark,
    unread: state.unread || fresh.length > 0,
    answered: answered.length ? [...next.answered, ...answered] : next.answered,
  };
}

// What is drawn ------------------------------------------------------------------

export type Row =
  | { kind: "day"; key: string; day: string }
  | { kind: "new"; key: "new" }
  | {
      kind: "message";
      key: string;
      message: MessageView;
      /** With name and picture; without, it goes on from the one before. */
      head: boolean;
    };

/** Written so soon after each other, messages of one person stand together. */
const TOGETHER_MS = 5 * 60_000;

export const together = (
  before: Pick<MessageView, "authorId" | "answer" | "createdAt"> | null,
  next: Pick<MessageView, "authorId" | "answer" | "createdAt">,
) =>
  before !== null &&
  before.authorId !== null &&
  before.authorId === next.authorId &&
  !before.answer &&
  !next.answer &&
  dayOf(before.createdAt) === dayOf(next.createdAt) &&
  Date.parse(next.createdAt) - Date.parse(before.createdAt) < TOGETHER_MS;

/** Messages with the days and the line "Neu" between them. */
export function rowsOf(
  messages: readonly MessageView[],
  mark: number,
  me: string,
): Row[] {
  const rows: Row[] = [];
  const line = firstNew(messages, mark, me)?.id;
  let before: MessageView | null = null;
  let day: string | null = null;
  for (const message of messages) {
    const written = dayOf(message.createdAt);
    if (written !== day)
      rows.push({ kind: "day", key: `day-${written}`, day: written });
    if (message.id === line) rows.push({ kind: "new", key: "new" });
    rows.push({
      kind: "message",
      key: message.id,
      message,
      head: message.id === line || !together(before, message),
    });
    before = message;
    day = written;
  }
  return rows;
}
