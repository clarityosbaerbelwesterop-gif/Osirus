import type { ChangesView } from "@/lib/teams/channel-types";

// Asks the server what is new for as long as somebody looks at the page:
// often while the team is talking, less often the longer it is quiet, never
// from a tab in the background. One question at a time, and nothing is
// skipped: the number only moves on once an answer was taken in.

/** Quiet for so long: ask every so often. */
const PACE = [
  { quietMs: 5 * 60_000, everyMs: 15_000 },
  { quietMs: 60_000, everyMs: 8_000 },
  { quietMs: 0, everyMs: 4_000 },
] as const;
/** Soon, but not at once: several reasons to ask come close together. */
const SOON_MS = 250;
/** After so many unanswered questions the page says it may be behind. */
const MISSED = 2;

export type Question = {
  since: number;
  channelId: string | null;
  /** The numbers of every channel, touched or not. */
  all: boolean;
};

export type Reply =
  | { kind: "changes"; changes: ChangesView }
  | { kind: "none" }
  /** There is nothing to ask for any more, and why. */
  | { kind: "over"; message: string };

/** The channel that is open. */
export type OpenRoom = {
  channelId: string;
  /** What it already knows. */
  rev: number;
  take: (changes: ChangesView) => void;
  /** Read it again from the start. False when that did not work. */
  restart: () => Promise<boolean>;
};

export function createWatch(page: {
  teamId: string;
  rev: number;
  ask: (question: Question) => Promise<Reply>;
  /** The channels and people that changed. */
  take: (changes: ChangesView) => void;
  behind: (behind: boolean) => void;
  over: (message: string) => void;
}) {
  let since = page.rev;
  let room: OpenRoom | null = null;
  // Counts the rooms that were opened: an answer to a question asked for a
  // former one says nothing about this one.
  let visit = 0;
  let all = true;
  let hurry = false;
  let restartOwed = false;
  let awake = false;
  let ended = false;
  let asking = false;
  let askedAt = 0;
  let missed = 0;
  let active = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const pace = () => {
    const quiet = Date.now() - active;
    return PACE.find((step) => quiet >= step.quietMs)!.everyMs;
  };
  const plan = (inMs: number) => {
    clearTimeout(timer);
    if (awake && !asking) timer = setTimeout(() => void look(), inMs);
  };
  const end = (message: string) => {
    ended = true;
    awake = false;
    page.over(message);
  };

  async function look() {
    asking = true;
    hurry = false;
    try {
      await ask();
    } finally {
      asking = false;
      // Something came up meanwhile: another room, or a wish to look soon.
      plan(hurry ? SOON_MS : pace());
    }
  }

  async function ask() {
    const at = visit;
    const everything = all;
    all = false;
    const reply = await page.ask({
      since,
      channelId: room?.channelId ?? null,
      all: everything,
    });
    askedAt = Date.now();
    if (reply.kind === "over") return end(reply.message);
    missed = reply.kind === "none" ? missed + 1 : 0;
    page.behind(missed >= MISSED);
    if (reply.kind === "none" || at !== visit) {
      // Not answered, or for a room that was left: the same again.
      all ||= everything;
      hurry ||= at !== visit;
      return;
    }
    const { changes } = reply;
    if (changes.teamId !== page.teamId)
      return end("Du bist inzwischen in einem anderen Team.");
    since = changes.rev;
    if (changes.messages.length || changes.reset) active = askedAt;
    page.take(changes);
    if (!room) return;
    room.take(changes);
    if (!changes.reset && !restartOwed) return;
    const done = await room.restart();
    if (at === visit) restartOwed = !done;
  }

  const soon = () => {
    active = Date.now();
    hurry = true;
    plan(SOON_MS);
  };

  return {
    /** The page is in front: look at once, also at what was read elsewhere. */
    wake() {
      if (ended || awake) return;
      awake = true;
      all = hurry = true;
      active = Date.now();
      plan(0);
    },
    rest() {
      awake = false;
      clearTimeout(timer);
    },
    /** Something was done here that others, or the numbers, show. */
    soon(everything = false) {
      all ||= everything;
      soon();
    },
    /** Somebody is at the page: no more long pauses. */
    touch() {
      const before = pace();
      active = Date.now();
      if (pace() < before) plan(Math.max(0, askedAt + pace() - Date.now()));
    },
    /** A channel opens. It may be older than what this page knows. */
    open(opening: OpenRoom) {
      visit += 1;
      room = opening;
      restartOwed = false;
      since = Math.min(since, opening.rev);
      all = true;
      soon();
      return () => {
        if (room !== opening) return;
        visit += 1;
        room = null;
      };
    },
  };
}

export type Watch = ReturnType<typeof createWatch>;
