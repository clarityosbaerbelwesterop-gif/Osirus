import type { Frame, LiveEvent, LiveView, Mark, Move } from "@/lib/live/view";

// What the screen of a live session shows, as one value. The stream and the
// answers to the person's own clicks arrive side by side; here they are put
// in order, so that nothing older ever replaces something newer.

export type Act = Move & { id: number };
/** Where the pointer of Osirus is, and how long it takes to get there. */
export type Pointer = Mark & { ms: number };
/** after: shown once the pointer of that step has arrived. */
export type Shown = Omit<Frame, "image"> & { image: string; after?: number };
/**
 * elsewhere: another window goes on with this session. gone: nobody is signed
 * in here any more, or there is no such session.
 */
export type Link = "open" | "lost" | "elsewhere" | "gone" | "closed";

type Picture = { hash: string; image: string };

export type Screen = {
  session: LiveView | null;
  /** The start of the computer, in one sentence. */
  starting: string | null;
  /** Osirus looks and decides. */
  thinking: boolean;
  act: Act | null;
  pointer: Pointer | null;
  frame: Shown | null;
  /** What the stream has sent last: "the same as before" means this one. */
  streamed: Picture | null;
  link: Link;
};

export const EMPTY: Screen = {
  session: null,
  starting: null,
  thinking: false,
  act: null,
  pointer: null,
  frame: null,
  streamed: null,
  link: "closed",
};

export type ScreenAction =
  | { type: "event"; event: LiveEvent }
  /** A session as a route has answered it. */
  | { type: "session"; session: LiveView }
  /** A picture that answers something the person did. */
  | { type: "frame"; frame: Frame }
  | { type: "link"; link: Link }
  | { type: "clear" };

/** A glide is quick, and a long way takes only a little longer. */
export function glideMs(
  from: { x: number; y: number },
  to: { x: number; y: number },
  size: { width: number; height: number },
) {
  const way = Math.hypot(to.x - from.x, to.y - from.y);
  if (way < 1) return 0;
  const share = Math.min(1, way / Math.hypot(size.width, size.height));
  return Math.round(180 + 300 * Math.sqrt(share));
}

function point(screen: Screen, at: Mark | null): Pointer | null {
  const { session, pointer } = screen;
  if (!at || !session) return pointer;
  // It comes in from the middle of the picture, not from outside.
  const from = pointer ?? { x: session.width / 2, y: session.height / 2 };
  return { ...at, ms: glideMs(from, at, session) };
}

/** Whether this says less than what is known already. */
function overtaken(known: LiveView, next: LiveView) {
  if (next.revision !== known.revision) return next.revision < known.revision;
  if (known.state === "ended") return next.state !== "ended";
  return next.steps < known.steps;
}

function withSession(screen: Screen, session: LiveView): Screen {
  const known = screen.session;
  if (known?.id !== session.id) return { ...EMPTY, link: screen.link, session };
  if (overtaken(known, session)) return screen;
  const next: Screen = {
    ...screen,
    session,
    starting: session.state === "starting" ? screen.starting : null,
    thinking: ["starting", "acting"].includes(session.state)
      ? screen.thinking
      : false,
  };
  const { pending } = session;
  return pending?.type === "approval" && pending.id !== known.pending?.id
    ? { ...next, pointer: point(next, pending.at) }
    : next;
}

function withFrame(
  screen: Screen,
  frame: Frame & { after?: number },
  streamed: boolean,
): Screen {
  const known = [screen.streamed, screen.frame].find(
    (picture) => picture?.hash === frame.hash,
  );
  const image = frame.image ?? known?.image ?? null;
  // Its picture is no longer here: the next one brings it.
  if (image === null) return screen;
  const next = streamed
    ? { ...screen, streamed: { hash: frame.hash, image } }
    : screen;
  if (screen.frame && frame.shot < screen.frame.shot) return next;
  const { after, ...shown } = frame;
  return {
    ...next,
    frame: { ...shown, image, ...(after === undefined ? {} : { after }) },
  };
}

export function reduceScreen(screen: Screen, action: ScreenAction): Screen {
  switch (action.type) {
    case "clear":
      return EMPTY;
    case "link":
      return screen.link === action.link
        ? screen
        : { ...screen, link: action.link };
    case "session":
      return withSession(screen, action.session);
    case "frame":
      return withFrame(screen, action.frame, false);
    case "event": {
      const { event } = action;
      switch (event.type) {
        case "session":
          return withSession(screen, event.session);
        case "starting":
          return { ...screen, starting: event.text };
        case "thinking":
          return { ...screen, thinking: true };
        case "act":
          return {
            ...screen,
            thinking: false,
            act: event,
            pointer: point(screen, event.at),
          };
        case "frame":
          return withFrame(screen, event, true);
        case "end":
          return screen;
      }
    }
  }
}
