import { elementFor, type HandoverReason, type Step } from "./action";
import { judge, withText, type Act } from "./consequence";
import type { Command, Expect } from "./machine";
import {
  elementOf,
  type Element,
  type Page,
  type PlacedElement,
  type Reply,
} from "./page";
import type { ApprovalCard, Mark, Move } from "./view";
import { approvalCard, deedOf, stepSentence, type Why } from "./words";

// From the model's step to an order for the computer: which element is
// meant, whether the person has to allow it first, and what is shown.

/** The steps that do something on the computer. */
export type ActingStep = Exclude<Step, { action: "ask" | "handover" | "done" }>;

/** One order with everything that is said about it. */
export type Deal = {
  command: Command;
  /** The pointer and the sentence the person sees. */
  move: Move;
  /** The same for the model's memory; words of the page only in quotes. */
  note: string;
  /** The heading of its approval. */
  deed: string;
};

export type Plan =
  /** allow: a form of this step may leave (a search, a cookie choice).
      enter: only the text goes in now; Enter is asked for afterwards. */
  | { next: "order"; deal: Deal; allow: boolean; enter?: true }
  | { next: "ask"; deal: Deal; card: ApprovalCard; accept?: string[] }
  | { next: "handover"; reason: HandoverReason }
  /** Not possible; the reason goes to the model. */
  | { next: "note"; note: string };

export type Circumstances = { personal: boolean; goal: string };

/** Why the person types here, and not Osirus. */
export const handoverFor = (
  secret: NonNullable<Element["secret"]>,
): HandoverReason => (secret === "card" ? "payment" : secret);

/** JSON quotes: what a page wrote stays on its line and inside its marks. */
export const quote = (value: string, max = 120) =>
  JSON.stringify(value.length > max ? value.slice(0, max - 1) + "…" : value);

const called = (element: Element) =>
  `${element.role || element.tag} ${quote(element.text || element.label || "without a name", 80)}`;

const markOf = ({ x, y, left, top, w, h }: PlacedElement): Mark => ({
  x,
  y,
  box: { left, top, width: w, height: h },
});

const expectOf = (url: string, { mark, spot }: Element): Expect => ({
  url,
  mark,
  spot,
});

/** An approval also holds for exactly the values that stood in the form. */
const bound = (deal: Deal, element: Element | null): Deal =>
  "expect" in deal.command && deal.command.expect && element
    ? {
        ...deal,
        command: {
          ...deal.command,
          expect: { ...deal.command.expect, load: element.load },
        },
      }
    : deal;

/** A key goes to the element with the focus, Enter only to this one. */
function keyDeal(
  step: Extract<Step, { action: "key" }>,
  page: Page | null,
): Deal {
  const focus = page?.focus ?? null;
  return {
    command: {
      do: "key",
      key: step.key,
      ...(step.key === "Enter" && page && focus
        ? { expect: expectOf(page.url, focus) }
        : {}),
    },
    move: { kind: "key", text: stepSentence(step, focus), at: null },
    note: `press ${step.key}`,
    deed: deedOf(step, focus),
  };
}

/**
 * target: what lies under a bare point (x, y), asked of the computer before,
 * because nothing is clicked that nobody has looked at.
 */
export function planStep(
  step: ActingStep,
  page: Page | null,
  target: Element | null,
  { personal, goal }: Circumstances,
): Plan {
  const placed = page ? elementFor(step, page) : null;
  const element = placed && page ? elementOf(page, placed) : target;
  const at: Mark | null = placed
    ? markOf(placed)
    : "x" in step && step.x !== undefined && step.y !== undefined
      ? { x: step.x, y: step.y, box: null }
      : null;
  const url = page?.url ?? "";
  const situation = {
    personal,
    goal,
    flagged: "final" in step && step.final === true,
    links: page?.elements.flatMap(({ href }) => (href ? [href] : [])),
  };

  const dealOf = (
    kind: Move["kind"],
    command: Command,
    note: string,
  ): Deal => ({
    command,
    move: { kind, text: stepSentence(step, element), at },
    note,
    deed: deedOf(step, element),
  });
  const settle = (act: Act, deal: Deal, about = element): Plan => {
    const verdict = judge(act, situation);
    if (!verdict.stop) return { next: "order", deal, allow: verdict.allow };
    return {
      next: "ask",
      deal: bound(deal, about),
      card: approvalCard(deal.deed, about, verdict, {
        url,
        title: page?.title ?? "",
      }),
    };
  };
  const plainly = (deal: Deal): Plan => ({ next: "order", deal, allow: false });

  switch (step.action) {
    case "open":
      return settle(
        { do: "open", url: step.url },
        dealOf(
          "open",
          { do: "open", url: step.url },
          `open ${quote(step.url, 300)}`,
        ),
      );

    case "click": {
      if (!at) return { next: "note", note: "click: nothing is there" };
      const command: Command = {
        do: "click",
        x: at.x,
        y: at.y,
        ...(element?.editable ? { field: true } : {}),
        ...(element ? { expect: expectOf(url, element) } : {}),
      };
      return settle(
        { do: "click", target: element },
        dealOf(
          "click",
          command,
          `click ${element ? called(element) : `at ${at.x},${at.y}`}`,
        ),
      );
    }

    case "type": {
      if (!at || !element?.editable)
        return { next: "note", note: "type: no text field is there" };
      if (element.secret)
        return { next: "handover", reason: handoverFor(element.secret) };
      const command = {
        do: "type" as const,
        x: at.x,
        y: at.y,
        text: step.text,
        replace: true,
        expect: expectOf(url, element),
      };
      const note = `type ${quote(step.text)} into ${called(element)}`;
      const typing = dealOf("type", command, note);
      if (!step.enter) return settle({ do: "other" }, typing);
      // Judged as the field will be: a search goes in one round trip.
      // Anything else is typed first, and the person decides about Enter
      // with the finished form before their eyes.
      const enter = judge(
        { do: "enter", target: withText(element, step.text) },
        situation,
      );
      if (enter.stop)
        return { next: "order", deal: typing, allow: false, enter: true };
      return {
        next: "order",
        deal: dealOf(
          "type",
          { ...command, enter: true },
          `${note} and press Enter`,
        ),
        allow: enter.allow,
      };
    }

    case "select": {
      if (!at || !element)
        return { next: "note", note: "select: no list is there" };
      return settle(
        { do: "select", target: element, option: step.option },
        dealOf(
          "click",
          {
            do: "select",
            x: at.x,
            y: at.y,
            option: step.option,
            expect: expectOf(url, element),
          },
          `select ${quote(step.option)} in ${called(element)}`,
        ),
      );
    }

    case "key": {
      const focus = page?.focus ?? null;
      return settle(
        step.key === "Enter" ? { do: "enter", target: focus } : { do: "other" },
        keyDeal(step, page),
        focus,
      );
    }

    case "scroll": {
      const { width = 1024, height = 640 } = page ?? {};
      const delta =
        Math.round((placed?.h ?? height) * 0.8) *
        (step.direction === "down" ? 1 : -1);
      const deal = dealOf(
        "scroll",
        {
          do: "scroll",
          x: at?.x ?? Math.round(width / 2),
          y: at?.y ?? Math.round(height / 2),
          delta,
        },
        `scroll ${step.direction}`,
      );
      return plainly({ ...deal, move: { ...deal.move, delta } });
    }

    case "back":
      return plainly(dealOf("back", { do: "back" }, "go back"));

    case "wait":
      return plainly(
        dealOf(
          "wait",
          { do: "wait", ms: Math.round(step.seconds * 1000) },
          "wait",
        ),
      );
  }
}

/**
 * The computer has stopped a step on its way: the page wanted to send
 * something nobody has allowed, or it asked back. The person decides about
 * the same step, on the page as it is now.
 */
export function planHeld(
  deal: Deal,
  answer: Reply,
  page: Page,
  accepted: readonly string[] = [],
): Plan {
  const why: Why | null = answer.asked
    ? { asked: answer.asked }
    : answer.held
      ? { held: answer.held }
      : null;
  if (!why) return { next: "note", note: `${deal.note}: stopped` };
  const card = (now: Deal, element: Element | null): Plan => ({
    next: "ask",
    deal: bound(now, element),
    card: approvalCard(now.deed, element, why, page),
    ...(answer.asked ? { accept: [...accepted, answer.asked] } : {}),
  });

  const { command } = deal;
  // The text is in the field already; only Enter is left to decide about.
  if (command.do === "type" && command.enter)
    return card(keyDeal({ action: "key", key: "Enter" }, page), page.focus);
  if (!("expect" in command) || !command.expect) return card(deal, null);
  const { mark, spot } = command.expect;
  const alike = (element: Element | PlacedElement | null) =>
    element?.mark === mark && element.spot === spot;
  if (command.do === "key")
    return alike(page.focus)
      ? card(deal, page.focus)
      : { next: "note", note: `${deal.note}: stopped, the field is gone` };
  const found = page.elements.filter(alike);
  if (found.length !== 1)
    return {
      next: "note",
      note: `${deal.note}: stopped before anything was sent, and the element is gone`,
    };
  const [placed] = found;
  return card(
    {
      ...deal,
      command: { ...command, x: placed.x, y: placed.y },
      move: { ...deal.move, at: markOf(placed) },
    },
    elementOf(page, placed),
  );
}

/** What a step has changed on the screen, for the model's memory. */
export function outcomeOf(
  before: { hash: string; url: string } | null,
  after: { hash: string; url: string; title: string },
) {
  if (before?.hash === after.hash) return "nothing changed on the screen";
  if (before?.url === after.url) return "the page changed";
  return `now at ${quote(after.url, 200)}, title ${quote(after.title, 80)}`;
}
