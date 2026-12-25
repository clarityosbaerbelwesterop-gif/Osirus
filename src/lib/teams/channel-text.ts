// A message in places that have one line for it: the inbox, a search result,
// the title of a task. No server imports.

/** What a message says, without the signs that only shape it. */
export function plainLine(body: string) {
  return body
    .replace(/^[ \t]*(?:```|~~~).*$/gm, " ")
    .replace(/^[ \t]*(?:#{1,6}|>+|[-*+]|\d{1,3}[.)])[ \t]+/gm, "")
    .replace(/!?\[([^\][\n]*)\]\([^()\n]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** The beginning of a text, ending with a word. */
export function shortened(text: string, chars: number) {
  if (text.length <= chars) return text;
  // Never half of an emoji at the end.
  const cut = text.slice(0, chars - 1).replace(/[\uD800-\uDBFF]$/, "");
  const space = cut.lastIndexOf(" ");
  return `${cut.slice(0, space > chars / 2 ? space : undefined).trimEnd()}…`;
}

/** What a task made from a message is called at first: its first line. */
export function taskTitle(body: string, chars: number) {
  const first = body
    .split("\n")
    .map(plainLine)
    .find((line) => line !== "");
  return shortened(first ?? "", chars);
}

/**
 * What the description of that task says: the whole message, when there is
 * more to it than the title. Lines and lists stay as they are.
 */
export function taskDetail(
  body: string,
  chars: { title: number; detail: number },
) {
  if (plainLine(body) === taskTitle(body, chars.title)) return "";
  const text = body
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .trim();
  return shortened(text, chars.detail);
}

/** Around a word the search has found (migration 053). */
export const FOUND_FROM = "\uE000";
export const FOUND_TO = "\uE001";

const EXCERPT_BEFORE = 60;
const EXCERPT_CHARS = 180;

/** The piece of a message around the first word that was found. */
export function excerpt(marked: string): { text: string; found: boolean }[] {
  const line = plainLine(marked);
  const first = line.indexOf(FOUND_FROM);
  let from = Math.max(0, first - EXCERPT_BEFORE);
  const word = line.indexOf(" ", from) + 1;
  if (from > 0 && word > 0 && word < first) from = word;
  // A last word that was found is not cut in the middle.
  let to = Math.min(line.length, from + EXCERPT_CHARS);
  if (line.lastIndexOf(FOUND_FROM, to - 1) > line.lastIndexOf(FOUND_TO, to - 1))
    to = line.indexOf(FOUND_TO, to) + 1;
  else if (to < line.length) to = Math.max(line.lastIndexOf(" ", to), first);

  const parts = line
    .slice(from, to)
    .split(FOUND_FROM)
    .flatMap((piece, index) => {
      if (index === 0) return [{ text: piece, found: false }];
      const [word = "", rest = ""] = piece.split(FOUND_TO);
      return [
        { text: word, found: true },
        { text: rest, found: false },
      ];
    })
    .filter((part) => part.text !== "");
  return [
    ...(from > 0 ? [{ text: "… ", found: false }] : []),
    ...parts,
    ...(to < line.length ? [{ text: " …", found: false }] : []),
  ];
}
