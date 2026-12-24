import type { HandoverReason } from "./action";

// What the screen gets to know about a session. Shared by the routes and the
// browser; nothing here reaches the server's own modules.

export type Shape = "wide" | "tall";
/** A computer's screen, and one that fills a phone held upright. */
export const FRAME_SIZES: Record<Shape, { width: number; height: number }> = {
  wide: { width: 1024, height: 640 },
  tall: { width: 480, height: 640 },
};

/** What stands on the approval card: exactly what is about to happen. */
export type ApprovalCard = {
  /** The step itself: "Klick auf „Absenden“". */
  deed: string;
  /** What it leads to, in one sentence. */
  outcome: string;
  /** The page: its title and its address without the rest of the path. */
  page: string;
  /** What stands beside the element, when that tells it from others. */
  beside: string | null;
  /** Where the form goes, when that is another place than the page. */
  recipient: string | null;
  /** What would go along. A secret is named, never shown. */
  fields: { label: string; value: string }[];
};

export type Mark = {
  x: number;
  y: number;
  /** The element, to outline it; null for a bare point. */
  box: { left: number; top: number; width: number; height: number } | null;
};

/** What the pointer of Osirus does while the computer carries out a step. */
export type Move = {
  kind: "open" | "click" | "type" | "key" | "scroll" | "back" | "wait";
  /** The step in one sentence. */
  text: string;
  at: Mark | null;
  /** Scrolling: down is positive. */
  delta?: number;
};

export type PendingView =
  /** at: the element it is about, to outline it in the picture. */
  | { id: string; type: "approval"; card: ApprovalCard; at: Mark | null }
  /** retry: nothing to answer, only to try again. */
  | { id: string; type: "question"; text: string; retry?: boolean }
  | { id: string; type: "handover"; reason: HandoverReason; text: string };

export type LiveState =
  "starting" | "acting" | "waiting" | "person" | "done" | "ended";

export type EndReason =
  "stopped" | "steps" | "time" | "cost" | "quota" | "idle" | "gone" | "failed";

export type LogLine = { by: "osirus" | "person"; text: string };

export type LiveView = {
  id: string;
  goal: string;
  demo: boolean;
  width: number;
  height: number;
  state: LiveState;
  revision: number;
  steps: number;
  maxSteps: number;
  /** When the time is up, as an ISO time; null until the first picture. */
  endsAt: string | null;
  pending: PendingView | null;
  result: { text: string; url: string | null } | null;
  end: { reason: EndReason; text: string } | null;
  log: LogLine[];
};

export type Frame = {
  /**
   * Null: the last picture this stream has sent, or the one the request
   * said it knows. Other pictures may have been shown in between.
   */
  image: string | null;
  hash: string;
  /** Counted by the computer: a later picture never gives way to an earlier. */
  shot: number;
  url: string;
  title: string;
  /** The field with the focus while the person holds the controls. */
  field?: { secret: boolean; multiline: boolean } | null;
};

export type LiveEvent =
  /** The session as it stands. Always first, and after every change. */
  | { type: "session"; session: LiveView }
  /** A sentence about the start of the computer. */
  | { type: "starting"; text: string }
  /** Osirus looks and decides. */
  | { type: "thinking" }
  /** A step begins: the pointer goes there while the computer does it. */
  | ({ type: "act"; id: number } & Move)
  /** A picture. after: show it once the pointer of that step has arrived. */
  | ({ type: "frame"; after?: number } & Frame)
  /** The stream ends. again: open the next one at once. */
  | { type: "end"; again: boolean };

export type StartRefusal = {
  error: string;
  message: string;
  /** Set when a session is already open. */
  session?: LiveView;
  /** When the next demo can start, as an ISO time. */
  again?: string;
  quota?: unknown;
};

/** The answer to a click or key of the person who holds the controls. */
export type InputAnswer = {
  frame: Frame | null;
  /** The page asks something in a window of its own. */
  asked: string | null;
  /** The person clicked a list: its entries. */
  choices: string[] | null;
  /** A sentence when it did not work. */
  problem: string | null;
};
