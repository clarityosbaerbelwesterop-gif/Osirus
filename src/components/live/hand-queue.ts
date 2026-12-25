import type { PersonInput } from "@/lib/live/action";

// What the person does with the controls, in the order they do it and one at
// a time: letters typed quickly go together, turns of the wheel add up.

const MOST_LETTERS = 2000;
const MOST_WAITING = 40;
const most = (delta: number) => Math.max(-2000, Math.min(2000, delta));

export function enqueue(
  queue: readonly PersonInput[],
  next: PersonInput,
): PersonInput[] {
  const last = queue.at(-1);
  const before = queue.slice(0, -1);
  if (
    last?.do === "text" &&
    next.do === "text" &&
    last.text.length + next.text.length <= MOST_LETTERS
  )
    return [...before, { do: "text", text: last.text + next.text }];
  if (last?.do === "scroll" && next.do === "scroll")
    return [...before, { ...next, delta: most(last.delta + next.delta) }];
  // The line is slow and a key is held down: more would only come later.
  return queue.length >= MOST_WAITING ? [...queue] : [...queue, next];
}

/** Text of any length in pieces the computer takes. */
export function textInputs(text: string): PersonInput[] {
  const letters = [...text];
  const pieces: PersonInput[] = [];
  while (letters.length)
    pieces.push({
      do: "text",
      // A letter may count twice (an emoji); a piece stays under the limit.
      text: letters.splice(0, MOST_LETTERS / 2).join(""),
    });
  return pieces;
}

/** send: false when the rest no longer fits, for example after a question. */
export function createHand(send: (input: PersonInput) => Promise<boolean>) {
  let queue: PersonInput[] = [];
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      for (let next = queue.shift(); next; next = queue.shift())
        if (!(await send(next))) queue = [];
    } finally {
      running = false;
    }
  };
  return {
    push(input: PersonInput) {
      queue = enqueue(queue, input);
      void run();
    },
    clear() {
      queue = [];
    },
  };
}

/** What the person means by an address: an address, or a search. */
export function addressOf(typed: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  if (/^https?:\/\/\S+$/i.test(text)) return text;
  if (/^[^\s/]+\.[^\s./]{2,}(\/\S*)?$/.test(text)) return `https://${text}`;
  return `https://www.bing.com/search?q=${encodeURIComponent(text)}`;
}
