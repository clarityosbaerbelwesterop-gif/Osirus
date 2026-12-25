import type { PeopleView } from "./channel-types";
import { personName } from "./channel-words";
import { AI_NAME } from "./mentions";
import { momentLabel } from "./words";

// What was said in a channel, as the AI reads it. Every line of a message
// begins with a sign of its own, so that nobody can write a line that looks
// like somebody else's message.

export type Said = {
  /** Who wrote it; for an answer of the AI, whoever asked. */
  authorId: string | null;
  byAi: boolean;
  body: string;
  createdAt: string;
  /** The beginning of the message it answers; empty when that is deleted. */
  answers?: string;
};

const MESSAGE_CHARS = 1_500;

/** What somebody wrote, line by line. */
export const quoted = (text: string) => text.replace(/^/gm, "> ");

function shown(said: Said, members: PeopleView["members"]) {
  const name = said.byAi
    ? `${AI_NAME} (du)`
    : personName(said.authorId, members);
  const body =
    said.body.length > MESSAGE_CHARS
      ? `${said.body.slice(0, MESSAGE_CHARS)} […]`
      : said.body;
  const to =
    said.answers === undefined
      ? ""
      : said.answers
        ? `, Antwort auf „${said.answers}“`
        : ", Antwort auf eine gelöschte Nachricht";
  return `${name}, ${momentLabel(said.createdAt)}${to}:\n${quoted(body)}`;
}

/**
 * The latest messages that fit, oldest first, and how many these are. The
 * first one can be kept in any case: it is what a thread is about.
 */
export function transcript(
  said: readonly Said[],
  members: PeopleView["members"],
  input: { chars: number; keepFirst: boolean },
) {
  const texts = said.map((one) => shown(one, members));
  const first = input.keepFirst ? texts.splice(0, 1) : [];
  const latest: string[] = [];
  let used = 0;
  for (const text of texts.toReversed()) {
    used += text.length;
    if (used > input.chars) break;
    latest.unshift(text);
  }
  const kept = [...first, ...latest];
  return { text: kept.join("\n\n"), count: kept.length };
}

/** Freitag, 25. Dezember 2026 um 14:05 */
export const rightNow = (now: Date) =>
  now.toLocaleString("de-DE", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Berlin",
  });
