import type { MessageView, PeopleView } from "./channel-types";
import { AI_NAME } from "./mentions";
import { nameOf } from "./task-types";
import { dayAfter, today } from "./words";

// Names and dates in a conversation. No server imports.

const BERLIN = "Europe/Berlin";

/** 14:05 */
export const clockLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString("de-DE", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: BERLIN,
  });

/** The calendar day a message was written on, as Germany counts it. */
export const dayOf = (iso: string) => today(new Date(iso));

/** Heute · Gestern · Montag, 21. Dezember · Montag, 21. Dezember 2026 */
export function dayTitle(day: string, current: string) {
  if (day === current) return "Heute";
  if (day === dayAfter(current, -1)) return "Gestern";
  return new Date(`${day}T12:00:00Z`).toLocaleDateString("de-DE", {
    weekday: "long",
    day: "numeric",
    month: "long",
    ...(day.slice(0, 4) === current.slice(0, 4)
      ? {}
      : { year: "numeric" as const }),
    timeZone: BERLIN,
  });
}

/** What somebody is called now; whoever has left has no name here. */
export const personName = (
  userId: string | null,
  members: PeopleView["members"],
) =>
  nameOf({
    id: userId,
    name: members.find((one) => one.userId === userId)?.name ?? null,
  });

export const authorName = (
  message: Pick<MessageView, "answer" | "authorId">,
  members: PeopleView["members"],
) => (message.answer ? AI_NAME : personName(message.authorId, members));

/** Until when somebody is away, or null. An absence ends by the calendar. */
export const awayUntil = (
  userId: string | null,
  absences: PeopleView["absences"],
  current: string,
) => {
  const absence = absences.find((one) => one.userId === userId);
  return absence && absence.until >= current ? absence.until : null;
};

/** "1 Antwort", "3 Antworten" */
export const answerCount = (answers: number) =>
  answers === 1 ? "1 Antwort" : `${answers} Antworten`;
