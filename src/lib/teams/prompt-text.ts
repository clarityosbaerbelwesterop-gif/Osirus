// Small tools for what the AI is told. No imports.

/** So many characters at most, and no half of one: an emoji counts as two. */
export const firstOf = (text: string, chars: number) =>
  text.slice(0, chars).replace(/[\ud800-\udbff]$/, "");

/** The beginning of a text that is too long to be told in full. */
export const cut = (text: string, chars: number) =>
  text.length > chars ? `${firstOf(text, chars)} […]` : text;

/** As many of the last texts as fit, in their order. */
export function lastThatFit(texts: readonly string[], chars: number) {
  const kept: string[] = [];
  let used = 0;
  for (const text of [...texts].reverse()) {
    if (used + text.length > chars) break;
    used += text.length;
    kept.unshift(text);
  }
  return kept;
}
