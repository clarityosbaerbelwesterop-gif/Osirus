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
  return `${name}, ${momentLabel(said.createdAt)}:\n${quoted(body)}`;
}

/**
 * The latest messages that fit, oldest first. The first one can be kept in
 * any case: it is what a thread is about.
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
  return [...first, ...latest].join("\n\n");
}
