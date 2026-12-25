// Who a message addresses. A mention is plain text, "@Lea Brandt": the server
// reads it to know who is to hear of it, the page to mark it and to suggest
// names. Both use this file, so what is marked is what was told. No server
// imports.

export type Nameable = { userId: string; name: string };

export const AI_NAME = "Osirus";
export const EVERYONE = "alle";

export type Mention =
  /** Two people of the same name are both meant. */
  { kind: "person"; userIds: string[] } | { kind: "everyone" } | { kind: "ai" };

export type FoundMention = { start: number; end: number; mention: Mention };

/** An @ that begins a mention: not in an address, a path or a word. */
const AT = /(?<![\p{L}\p{N}_.@/+-])@/gu;
/** What may not follow a name, or it is a longer one. */
const GOES_ON = /^(?:[\p{L}\p{N}_]|-[\p{L}\p{N}])/u;

/** Without case, and with İ as the i it is typed as: "İbrahim" is "@ibrahim". */
const folded = (text: string) => text.toLowerCase().replaceAll("\u0307", "");

type Label = { label: string; mention: Mention };

/** What one can be called: by the whole name, or by a first name only one has. */
function labels(people: readonly Nameable[]): Label[] {
  const known = new Map<string, Label>();
  const add = (label: string, userId: string) => {
    const mention = known.get(folded(label))?.mention;
    if (mention?.kind === "person") mention.userIds.push(userId);
    else
      known.set(folded(label), {
        label,
        mention: { kind: "person", userIds: [userId] },
      });
  };
  const named = people.map((one) => ({
    userId: one.userId,
    name: one.name.normalize("NFC").trim(),
  }));
  for (const one of named) if (one.name) add(one.name, one.userId);

  const byFirst = new Map<string, { first: string; userIds: string[] }>();
  for (const { userId, name } of named) {
    const [first, ...rest] = name.split(/\s+/);
    // Not "Dr.", and not a name of one word: that is known already.
    if (!first || !rest.length || !/^[\p{L}\p{M}'’-]{2,}$/u.test(first))
      continue;
    const called = byFirst.get(folded(first));
    if (called) called.userIds.push(userId);
    else byFirst.set(folded(first), { first, userIds: [userId] });
  }
  for (const [key, { first, userIds }] of byFirst)
    if (userIds.length === 1 && !known.has(key)) add(first, userIds[0]!);

  // These two mean the same in every team, whatever somebody is called.
  known.set(folded(AI_NAME), { label: AI_NAME, mention: { kind: "ai" } });
  known.set(EVERYONE, { label: EVERYONE, mention: { kind: "everyone" } });
  return [...known.values()].sort((a, b) => b.label.length - a.label.length);
}

/** Every mention in a text, in order. */
export function findMentions(
  text: string,
  people: readonly Nameable[],
): FoundMention[] {
  const found: FoundMention[] = [];
  if (!text.includes("@")) return found;
  const known = labels(people).map((one) => ({
    ...one,
    folded: folded(one.label),
  }));
  for (const { index } of text.matchAll(AT)) {
    const start = index + 1;
    const hit = known.find(({ label, folded: wanted }) => {
      const end = start + label.length;
      return (
        folded(text.slice(start, end)) === wanted &&
        !GOES_ON.test(text.slice(end, end + 3))
      );
    });
    if (hit)
      found.push({
        start: index,
        end: start + hit.label.length,
        mention: hit.mention,
      });
  }
  return found;
}

/** The text with everything written as code blanked out. */
const withoutCode = (text: string) =>
  text
    .replace(/(^|\n)(```|~~~)[^]*?(?:\n\2|$)/g, (code) =>
      " ".repeat(code.length),
    )
    .replace(/(`+)(?!`)[^\n]*?[^`]\1(?!`)/g, (code) => " ".repeat(code.length));

/** Whom a message is for. */
export function addressees(text: string, people: readonly Nameable[]) {
  const named = new Set<string>();
  let everyone = false;
  let ai = false;
  for (const { mention } of findMentions(withoutCode(text), people)) {
    if (mention.kind === "person")
      for (const userId of mention.userIds) named.add(userId);
    everyone ||= mention.kind === "everyone";
    ai ||= mention.kind === "ai";
  }
  return { named: [...named], everyone, ai };
}

// Suggestions while typing ----------------------------------------------------

export type Suggestion = {
  /** What is written into the text, without the @. */
  name: string;
  kind: Mention["kind"];
  /** Set for a person. */
  userId: string | null;
};

const MOST_SUGGESTED = 8;

/** The mention being typed right before the cursor. */
export function mentionAt(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const typed = /(?<![\p{L}\p{N}_.@/+-])@([^@\n]{0,60})$/u.exec(before);
  return typed ? { start: typed.index, query: typed[1]! } : null;
}

/** Who could be meant, the best first; nothing when nobody fits. */
export function suggestions(
  query: string,
  people: readonly Nameable[],
  may: { askAi: boolean; callEveryone: boolean },
): Suggestion[] {
  const wanted = folded(query);
  // "@Lea " is finished. "@Lea B" still looks for somebody.
  if (/^\s|\s\s/.test(wanted)) return [];
  const all: Suggestion[] = [
    ...(may.askAi
      ? [{ name: AI_NAME, kind: "ai" as const, userId: null }]
      : []),
    ...(may.callEveryone
      ? [{ name: EVERYONE, kind: "everyone" as const, userId: null }]
      : []),
    ...people.map((one) => ({
      name: one.name,
      kind: "person" as const,
      userId: one.userId,
    })),
  ];
  const rank = ({ name }: Suggestion) => {
    const label = folded(name);
    if (label.startsWith(wanted)) return 0;
    return label.split(/[\s-]+/).some((word) => word.startsWith(wanted))
      ? 1
      : 2;
  };
  return all
    .map((one, index) => ({ one, index, rank: rank(one) }))
    .filter((entry) => entry.rank < 2)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, MOST_SUGGESTED)
    .map((entry) => entry.one);
}

/** The text with a suggestion in place of what was typed, and the cursor after it. */
export function complete(
  text: string,
  cursor: number,
  start: number,
  name: string,
) {
  const after = text.slice(cursor);
  const written = `${text.slice(0, start)}@${name}`;
  // One space, unless something stands there already.
  const gap = /^[\s.,!?;:)]/.test(after) ? "" : " ";
  return {
    text: `${written}${gap}${after}`,
    cursor: written.length + (gap || /^\s/.test(after) ? 1 : 0),
  };
}
