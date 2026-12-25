// Small tools for what the AI is told. No imports.

/** The beginning of a text that is too long to be told in full. */
export const cut = (text: string, chars: number) =>
  text.length > chars ? `${text.slice(0, chars)} […]` : text;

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
