import type { LiveEvent, StartRefusal } from "@/lib/live/view";
import type { Link } from "./screen-state";

// The line to the server: single requests, and the stream of a session that
// is opened again whenever it breaks or its slice is over.

export type Answer<T> =
  | { ok: true; body: T }
  | ({ ok: false; status: number; message: string } & {
      refusal: Partial<StartRefusal>;
    });

const SENTENCES: Record<number, string> = {
  0: "Keine Verbindung. Prüfe dein Netz und versuch es noch einmal.",
  401: "Du bist nicht mehr angemeldet. Lade die Seite neu und melde dich an.",
  429: "Das war gerade etwas viel auf einmal. Warte kurz und versuch es noch einmal.",
};
const OTHERWISE = "Das hat nicht geklappt. Versuch es noch einmal.";

export async function post<T>(path: string, body: unknown): Promise<Answer<T>> {
  let status = 0;
  let refusal: Partial<StartRefusal> = {};
  try {
    const response = await fetch(`/api/live${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    status = response.status;
    const answer = (await response.json().catch(() => ({}))) as T;
    if (response.ok) return { ok: true, body: answer };
    refusal = answer as Partial<StartRefusal>;
  } catch {
    // No connection: status 0.
  }
  return {
    ok: false,
    status,
    message: refusal.message ?? SENTENCES[status] ?? OTHERWISE,
    refusal,
  };
}

/** The whole events in what has arrived, and the beginning of the next. */
export function readEvents(text: string): {
  events: LiveEvent[];
  rest: string;
} {
  const parts = text.split("\n\n");
  const rest = parts.pop() ?? "";
  const events = parts.flatMap((part) => {
    if (!part.startsWith("data: ")) return [];
    try {
      return [JSON.parse(part.slice(6)) as LiveEvent];
    } catch {
      return [];
    }
  });
  return { events, rest };
}

/** The server says something at least every 15 seconds; this is silence. */
const SILENCE_MS = 40_000;

/** What arrives, piece by piece; ends as well when the line has gone dead. */
async function* arriving(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    for (;;) {
      clearTimeout(timer);
      timer = setTimeout(
        () => void reader.cancel().catch(() => undefined),
        SILENCE_MS,
      );
      const { value, done } = await reader.read();
      if (done) return;
      yield decoder.decode(value, { stream: true });
    }
  } finally {
    clearTimeout(timer);
  }
}

/** How long to wait before the next try. */
export const retryMs = (failures: number) =>
  Math.min(8_000, 400 * 2 ** Math.max(0, failures - 1));

export type Following = {
  event: (event: LiveEvent) => void;
  link: (link: Link) => void;
  signal: AbortSignal;
  /** Settles after this time, or earlier when there is reason to hope. */
  rest: (ms: number, signal: AbortSignal) => Promise<void>;
};

/**
 * Follows a session until it is over, somebody else goes on with it, or the
 * signal ends it.
 */
export async function follow(
  id: string,
  { event, link, signal, rest }: Following,
): Promise<void> {
  let failures = 0;
  while (!signal.aborted) {
    let end: { again: boolean } | null = null;
    let over = false;
    try {
      const response = await fetch(`/api/live/${id}/stream`, {
        method: "POST",
        signal,
      });
      // Not signed in any more, or no such session: trying again is no use.
      if ([401, 404].includes(response.status)) return link("closed");
      if (response.ok && response.body) {
        let text = "";
        for await (const piece of arriving(response.body)) {
          const read = readEvents(text + piece);
          text = read.rest;
          for (const next of read.events) {
            failures = 0;
            link("open");
            if (next.type === "end") end = next;
            else {
              if (next.type === "session")
                over = next.session.state === "ended";
              event(next);
            }
          }
        }
      }
    } catch {
      // Broken off: tried again below.
    }
    if (signal.aborted) return;
    if (end && !end.again) return link(over ? "closed" : "elsewhere");
    if (!end) {
      failures += 1;
      link("lost");
      await rest(retryMs(failures), signal);
    }
  }
}
