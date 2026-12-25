import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  newFurtherUp,
  opened,
  rowsOf,
  step,
  worthTelling,
  type RoomState,
} from "../src/components/team/channels/flow";
import {
  createWatch,
  type OpenRoom,
  type Question,
  type Reply,
} from "../src/components/team/channels/watch";
import type {
  ChangesView,
  MessageView,
  RoomView,
} from "../src/lib/teams/channel-types";

// An open channel between two looks at the server: how messages fit into
// what is shown, and when the page asks again.

const ME = "me";
const LEA = "lea";

const message = (
  position: number,
  patch: Partial<MessageView> = {},
): MessageView => ({
  id: `m${position}`,
  channelId: "c",
  threadId: null,
  position,
  changed: position,
  authorId: LEA,
  answer: null,
  body: `Nummer ${position}`,
  everyone: false,
  key: null,
  createdAt: "2026-12-23T09:00:00.000Z",
  edited: false,
  deleted: false,
  thread: null,
  task: null,
  ...patch,
});

const upTo = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => message(from + index));

const room = (patch: Partial<RoomView> = {}): RoomView => ({
  channelId: "c",
  rev: 20,
  readTo: 20,
  wasAway: false,
  messages: upTo(11, 20),
  earlier: true,
  later: false,
  answered: [],
  target: null,
  ...patch,
});

const news = (rev: number, messages: MessageView[]): ChangesView => ({
  teamId: "t",
  rev,
  reset: false,
  messages,
  channels: [],
  people: null,
});

const start = (patch?: Partial<RoomView>) =>
  opened({ room: room(patch), me: ME });
const arrives = (
  state: RoomState,
  changes: ChangesView,
  at: { reading?: boolean; readingThread?: boolean } = {},
) =>
  step(state, {
    type: "changes",
    changes,
    me: ME,
    reading: at.reading ?? true,
    readingThread: at.readingThread ?? false,
  });
const positions = (state: { messages: MessageView[] }) =>
  state.messages.map((one) => one.position);

describe("what is shown of a channel", () => {
  it("puts new messages at the end and changed ones in their place", () => {
    const state = arrives(
      start(),
      news(23, [
        message(12, { changed: 22, body: "Neu gefasst", edited: true }),
        message(21),
        message(23),
      ]),
    );

    expect(positions(state)).toEqual([
      ...upTo(11, 21).map((m) => m.position),
      23,
    ]);
    expect(state.messages[1]!.body).toBe("Neu gefasst");
    expect(state.rev).toBe(23);
  });

  it("never goes back to an older version of a message", () => {
    const edited = arrives(
      start(),
      news(30, [message(15, { changed: 30, body: "Neu" })]),
    );

    const late = step(edited, {
      type: "taken",
      messages: [message(15, { changed: 25, body: "Alt" })],
    });

    expect(late.messages[4]!.body).toBe("Neu");
  });

  it("leaves out what is not loaded, and has it right once the page comes", () => {
    // Message 5 is deleted while the page with it is on its way.
    const state = arrives(
      start(),
      news(21, [message(5, { changed: 21, deleted: true, body: "" })]),
    );
    expect(positions(state)[0]).toBe(11);

    const loaded = step(state, {
      type: "extended",
      thread: null,
      side: "earlier",
      from: 11,
      page: { messages: upTo(1, 10), earlier: false, later: true },
    });

    expect(positions(loaded)).toEqual(upTo(1, 20).map((m) => m.position));
    expect(loaded.messages[4]).toMatchObject({ deleted: true, body: "" });
    expect(loaded).toMatchObject({ earlier: false, later: false });
  });

  it("ignores a page asked for from another place", () => {
    const state = start();
    expect(
      step(state, {
        type: "extended",
        thread: null,
        side: "earlier",
        from: 99,
        page: { messages: upTo(1, 10), earlier: false, later: true },
      }),
    ).toBe(state);
  });

  it("does not tear a hole after a jump: the new comes when the way there is loaded", () => {
    const jumped = step(start(), {
      type: "moved",
      page: { messages: upTo(1, 5), earlier: false, later: true },
    });
    const state = arrives(jumped, news(21, [message(21)]), { reading: false });
    expect(positions(state)).toEqual([1, 2, 3, 4, 5]);

    const end = step(state, {
      type: "extended",
      thread: null,
      side: "later",
      from: 5,
      page: { messages: upTo(6, 20), earlier: true, later: false },
    });
    expect(positions(end)).toEqual(upTo(1, 21).map((m) => m.position));
  });
});

describe("the line for new messages", () => {
  const line = (state: RoomState) => {
    const rows = rowsOf(state.messages, state.mark, ME);
    const at = rows.findIndex((row) => row.kind === "new");
    const next = rows[at + 1];
    return at >= 0 && next?.kind === "message" ? next.message.position : null;
  };

  it("stands before the first unread message, never before one's own", () => {
    expect(line(start({ readTo: 15 }))).toBe(16);
    expect(
      line(
        start({
          readTo: 15,
          messages: upTo(11, 20).map((one) =>
            one.position < 19 ? { ...one, authorId: ME } : one,
          ),
        }),
      ),
    ).toBe(19);
    expect(line(start())).toBeNull();
  });

  it("does not appear for what arrives before the reader's eyes", () => {
    const state = arrives(start(), news(21, [message(21)]));
    expect(line(state)).toBeNull();
    // Away from the page, or further up: this is where to go on.
    expect(
      line(arrives(state, news(22, [message(22)]), { reading: false })),
    ).toBe(22);
  });

  it("stays while one reads on, and goes when all was seen", () => {
    const state = arrives(start({ readTo: 15 }), news(21, [message(21)]));
    expect(line(state)).toBe(16);
    expect(line(step(state, { type: "seen" }))).toBeNull();
  });

  it("knows when the first unread message is further up", () => {
    expect(newFurtherUp(start({ readTo: 3 }))).toBe(true);
    expect(newFurtherUp(start({ readTo: 15 }))).toBe(false);
    expect(newFurtherUp(start({ readTo: 3, earlier: false }))).toBe(false);
  });
});

describe("whether a summary is offered", () => {
  const offered = (patch: Partial<RoomView>) => worthTelling(start(patch), ME);

  it("is so when a lot is new, also further up than what is loaded", () => {
    expect(offered({ readTo: 15 })).toBe(true);
    expect(offered({ readTo: 16 })).toBe(false);
    expect(offered({ readTo: 3 })).toBe(true);
  });

  it("is so for anything new after an absence, and not without news", () => {
    expect(offered({ readTo: 19, wasAway: true })).toBe(true);
    expect(offered({ wasAway: true })).toBe(false);
    const mine = [...upTo(11, 20), message(21, { authorId: ME })];
    expect(offered({ messages: mine, wasAway: true })).toBe(false);
  });

  it("counts an answer in a thread as something new", () => {
    const above = message(5, {
      thread: {
        answers: 1,
        last: 21,
        lastAt: "2026-12-23T09:00:00.000Z",
        working: false,
        unanswered: false,
      },
    });

    expect(offered({ answered: [above], wasAway: true })).toBe(true);
    // A mention in a thread that was read, but not opened: nothing to tell.
    expect(offered({ answered: [above], readTo: 21, wasAway: true })).toBe(
      false,
    );
  });

  it("ends once everything was seen", () => {
    const state = start({ readTo: 12 });

    expect(worthTelling(state, ME)).toBe(true);
    expect(worthTelling(step(state, { type: "seen" }), ME)).toBe(false);
  });
});

describe("whether something is unread", () => {
  it("counts others only", () => {
    expect(start().unread).toBe(false);
    expect(start({ readTo: 12 }).unread).toBe(true);
    expect(
      arrives(start(), news(21, [message(21, { authorId: ME })])).unread,
    ).toBe(false);
    expect(arrives(start(), news(21, [message(21)])).unread).toBe(true);
    // An answer of the AI counts once it is there, also to one's own question.
    const answer = (state: "working" | "done") =>
      message(21, { threadId: "m20", authorId: ME, answer: state });
    expect(arrives(start(), news(21, [answer("working")])).unread).toBe(false);
    expect(arrives(start(), news(21, [answer("done")])).unread).toBe(true);
  });
});

describe("threads", () => {
  const above = (changed: number) =>
    message(12, {
      changed,
      thread: {
        answers: 1,
        last: changed,
        lastAt: null,
        working: false,
        unanswered: false,
      },
    });
  const answer = (position: number, patch: Partial<MessageView> = {}) =>
    message(position, { threadId: "m12", ...patch });
  const newIn = (state: RoomState) => state.answered.map((one) => one.above.id);

  it("are pointed out when somebody else answers, until they were read", () => {
    const state = arrives(start(), news(21, [above(21), answer(21)]));
    expect(newIn(state)).toEqual(["m12"]);
    expect(positions(state)).toEqual(upTo(11, 20).map((m) => m.position));

    const again = arrives(state, news(22, [above(22), answer(22)]));
    expect(newIn(again)).toEqual(["m12"]);
    expect(again.answered[0]!.above.changed).toBe(22);
    expect(newIn(step(again, { type: "thread_read", id: "m12" }))).toEqual([]);
  });

  it("are not when one answers oneself, or looks at the thread", () => {
    expect(
      newIn(
        arrives(start(), news(21, [above(21), answer(21, { authorId: ME })])),
      ),
    ).toEqual([]);
    const open = step(start(), { type: "thread_opened", id: "m12" });
    expect(
      newIn(
        arrives(open, news(21, [above(21), answer(21)]), {
          readingThread: true,
        }),
      ),
    ).toEqual([]);
  });

  it("open with what arrived while they were loading", () => {
    const opening = step(start(), { type: "thread_opened", id: "m12" });
    expect(opening.thread).toMatchObject({ state: "loading", messages: [] });
    const state = arrives(opening, news(22, [above(22), answer(22)]));

    const loaded = step(state, {
      type: "thread_loaded",
      above: above(21),
      page: { messages: [answer(21)], earlier: false, later: false },
    });

    expect(loaded.thread).toMatchObject({ state: "ready", earlier: false });
    expect(positions(loaded.thread!)).toEqual([21, 22]);
    expect(loaded.thread!.above!.changed).toBe(22);
  });

  it("begin their new answers where the reader had stopped", () => {
    const state = arrives(start(), news(21, [above(21), answer(21)]));
    // The channel itself was read on meanwhile.
    const later = arrives(state, news(25, [message(25)]));
    const open = step(later, { type: "thread_opened", id: "m12" });

    expect(open.thread!.mark).toBe(20);
  });

  it("move an answer of the AI to where it arrived", () => {
    const open = step(step(start(), { type: "thread_opened", id: "m12" }), {
      type: "thread_loaded",
      above: above(21),
      page: {
        messages: [
          answer(21, { id: "ai", answer: "working", body: "" }),
          answer(22),
        ],
        earlier: false,
        later: false,
      },
    });

    const done = arrives(
      open,
      news(23, [
        above(23),
        answer(23, { id: "ai", answer: "done", body: "Fertig" }),
      ]),
    );

    expect(done.thread!.messages.map((one) => one.id)).toEqual(["m22", "ai"]);
  });
});

describe("how messages stand together", () => {
  const rows = (messages: MessageView[]) =>
    rowsOf(messages, 1_000, ME).map((row) =>
      row.kind === "message" ? (row.head ? "head" : "on") : row.kind,
    );
  const at = (position: number, time: string, patch = {}) =>
    message(position, { createdAt: time, ...patch });

  it("groups one person's messages of a few minutes", () => {
    expect(
      rows([
        at(1, "2026-12-23T09:00:00Z"),
        at(2, "2026-12-23T09:04:00Z"),
        at(3, "2026-12-23T09:09:30Z"),
        at(4, "2026-12-23T09:10:00Z", { authorId: ME }),
      ]),
    ).toEqual(["day", "head", "on", "head", "head"]);
  });

  it("begins a new day at midnight in Germany", () => {
    expect(
      rows([at(1, "2026-12-22T22:59:00Z"), at(2, "2026-12-22T23:01:00Z")]),
    ).toEqual(["day", "head", "day", "head"]);
  });

  it("never groups people who have left: they could be two", () => {
    expect(
      rows([
        at(1, "2026-12-23T09:00:00Z", { authorId: null }),
        at(2, "2026-12-23T09:01:00Z", { authorId: null }),
      ]),
    ).toEqual(["day", "head", "head"]);
  });
});

describe("asking the server", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-23T09:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A page whose questions are kept, and answered by hand or at once. */
  function page(answer: (question: Question) => Reply | Promise<Reply>) {
    const asked: Question[] = [];
    const said = { behind: false, over: null as string | null };
    const took: ChangesView[] = [];
    const watch = createWatch({
      teamId: "t",
      rev: 10,
      ask: async (question) => {
        asked.push(question);
        return answer(question);
      },
      take: (changes) => void took.push(changes),
      behind: (behind) => void (said.behind = behind),
      over: (text) => void (said.over = text),
    });
    return { watch, asked, said, took };
  }
  const quiet = ({ since }: Question): Reply => ({
    kind: "changes",
    changes: news(since, []),
  });
  const roomAt = (rev: number, patch: Partial<OpenRoom> = {}): OpenRoom => ({
    channelId: "c",
    rev,
    take: () => {},
    restart: async () => true,
    ...patch,
  });
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it("asks at once, every four seconds, and less when it stays quiet", async () => {
    const { watch, asked } = page(quiet);
    watch.wake();
    await pass(0);
    expect(asked).toEqual([{ since: 10, channelId: null, all: true }]);

    await pass(20_000);
    expect(asked).toHaveLength(6);
    expect(asked[5]).toEqual({ since: 10, channelId: null, all: false });

    await pass(60_000);
    const minute = asked.length;
    await pass(80_000);
    expect(asked.length - minute).toBe(10);

    await pass(4 * 60_000);
    const long = asked.length;
    await pass(60_000);
    expect(asked.length - long).toBe(4);

    // Somebody touches the page: no waiting for the long pause to end.
    watch.touch();
    await pass(4_000);
    expect(asked.length - long).toBeGreaterThanOrEqual(5);
  });

  it("does not ask from the background, and at once on coming back", async () => {
    const { watch, asked } = page(quiet);
    watch.wake();
    await pass(0);
    watch.rest();
    await pass(60 * 60_000);
    expect(asked).toHaveLength(1);

    watch.wake();
    await pass(0);

    expect(asked).toHaveLength(2);
    expect(asked[1]!.all).toBe(true);
  });

  it("moves on only from what was answered", async () => {
    let online = false;
    const { watch, asked, said, took } = page(() =>
      online
        ? { kind: "changes", changes: news(14, [message(14)]) }
        : { kind: "none" },
    );
    watch.wake();
    await pass(0);
    expect(said.behind).toBe(false);
    await pass(4_000);
    expect(said.behind).toBe(true);

    online = true;
    await pass(4_000);

    expect(asked.map((one) => one.since)).toEqual([10, 10, 10]);
    // What the first look was to bring is still asked for.
    expect(asked[2]!.all).toBe(true);
    expect(said.behind).toBe(false);
    expect(took).toHaveLength(1);
    await pass(4_000);
    expect(asked[3]).toMatchObject({ since: 14, all: false });
  });

  it("asks a channel that knows less from where it stands", async () => {
    const { watch, asked } = page(quiet);
    watch.wake();
    await pass(0);

    watch.open(roomAt(7));
    await pass(1_000);

    expect(asked[1]).toEqual({ since: 7, channelId: "c", all: true });
  });

  it("drops an answer for a channel that was left, and asks again", async () => {
    const answers: ((reply: Reply) => void)[] = [];
    const { watch, asked, took } = page(
      () => new Promise<Reply>((resolve) => answers.push(resolve)),
    );
    const first: ChangesView[] = [];
    const second: ChangesView[] = [];
    watch.wake();
    watch.open(roomAt(10, { take: (one) => void first.push(one) }));
    await pass(300);
    expect(asked).toHaveLength(1);

    watch.open(
      roomAt(9, { channelId: "d", take: (one) => void second.push(one) }),
    );
    answers[0]!({ kind: "changes", changes: news(12, [message(12)]) });
    await pass(300);

    expect(took).toEqual([]);
    expect(first).toEqual([]);
    expect(asked[1]).toEqual({ since: 9, channelId: "d", all: true });
    answers[1]!({ kind: "changes", changes: news(12, []) });
    await pass(0);
    expect(second).toHaveLength(1);
  });

  it("has a channel read again when too much happened, until that worked", async () => {
    let since = 10;
    const { watch } = page((question) => ({
      kind: "changes",
      changes: {
        ...news((since = question.since + 1), []),
        reset: since === 11,
      },
    }));
    const restart = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    watch.open(roomAt(10, { restart }));
    watch.wake();
    await pass(0);
    expect(restart).toHaveBeenCalledTimes(1);

    await pass(4_000);
    expect(restart).toHaveBeenCalledTimes(2);
    await pass(8_000);
    expect(restart).toHaveBeenCalledTimes(2);
  });

  it("stops when there is nothing to ask for any more", async () => {
    const { watch, asked, said } = page(() => ({
      kind: "over",
      message: "Du bist nicht mehr in diesem Team.",
    }));
    watch.wake();
    await pass(0);
    watch.rest();
    watch.wake();
    watch.soon();
    await pass(60_000);

    expect(asked).toHaveLength(1);
    expect(said.over).toBe("Du bist nicht mehr in diesem Team.");
  });

  it("stops when the person is in another team by now", async () => {
    const { watch, asked, said, took } = page(({ since }) => ({
      kind: "changes",
      changes: { ...news(since, []), teamId: "other" },
    }));
    watch.wake();
    await pass(30_000);

    expect(asked).toHaveLength(1);
    expect(took).toEqual([]);
    expect(said.over).toContain("anderen Team");
  });
});
