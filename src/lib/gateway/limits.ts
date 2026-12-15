// What a model service says about its own limits, read from its answers, so
// routing waits out a spent limit instead of collecting a refusal on every
// request (a rate-limit ledger, as in the multi-provider routers).
//
// Services report limits differently:
// - OpenAI style (Groq and others): x-ratelimit-remaining-requests / -tokens
//   with x-ratelimit-reset-requests / -tokens as durations ("2m59.56s").
//   Groq's request window is a day, its token window a minute.
// - Cerebras: the window in the name, x-ratelimit-remaining-requests-day and
//   x-ratelimit-remaining-tokens-minute, resets in seconds.
// - OpenRouter: x-ratelimit-remaining with x-ratelimit-reset in milliseconds
//   since the epoch, only on a 429 for a free-model limit.
// - Anyone: retry-after in seconds or as a date, retry-after-ms.
//
// Waiting out a limit is honouring it. Nothing here moves a request to
// another key of the same service (stream.ts: no key failover on limits).

export type LimitWindow = {
  kind: "requests" | "tokens";
  remaining: number;
  /** Milliseconds until the window resets, when the service said. */
  resetMs?: number;
  /** The window is a day (a daily allowance, not a per-minute one). */
  daily: boolean;
};

/** Below this many tokens left in a window, the next request likely fails. */
export const TOKEN_FLOOR = 1_000;

/** The longest a limit the service reported keeps a model waiting. */
export const MAX_REPORTED_WAIT_MS = 24 * 60 * 60 * 1000;

const DURATION_PART = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;

/**
 * A duration as services write it: "1m30.5s", "6m0s", "2s", "120ms",
 * "1h2m3s", or plain seconds ("30", "0.5"). Undefined when unreadable.
 */
export function parseDuration(
  value: string | null | undefined,
): number | undefined {
  const text = value?.trim().toLowerCase();
  if (!text) return undefined;
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  let total = 0;
  let consumed = 0;
  for (const match of text.matchAll(DURATION_PART)) {
    const amount = Number(match[1]);
    const unit = match[2];
    total +=
      unit === "h"
        ? amount * 3_600_000
        : unit === "m"
          ? amount * 60_000
          : unit === "s"
            ? amount * 1000
            : amount;
    consumed += match[0].length;
  }
  // Every character must belong to a part: "5 minutes" is not a duration.
  return consumed === text.length && consumed > 0
    ? Math.round(total)
    : undefined;
}

/**
 * A reset as services write it: a duration, seconds, or a moment in seconds
 * or milliseconds since the epoch. Milliseconds from `now`.
 */
export function parseReset(
  value: string | null | undefined,
  now = Date.now(),
): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (/^\d+(\.\d+)?$/.test(text)) {
    const number = Number(text);
    // A moment, not a span: in milliseconds or in seconds since the epoch.
    if (number > 1e11) return Math.max(0, Math.round(number - now));
    if (number > 1e9) return Math.max(0, Math.round(number * 1000 - now));
    return Math.round(number * 1000);
  }
  return parseDuration(text);
}

function count(value: string | null) {
  if (value === null || value.trim() === "") return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

const WINDOWS: Array<{
  kind: LimitWindow["kind"];
  remaining: string;
  reset: string;
  daily: boolean;
}> = [
  {
    kind: "requests",
    remaining: "x-ratelimit-remaining-requests-day",
    reset: "x-ratelimit-reset-requests-day",
    daily: true,
  },
  {
    kind: "requests",
    remaining: "x-ratelimit-remaining-requests-minute",
    reset: "x-ratelimit-reset-requests-minute",
    daily: false,
  },
  {
    kind: "requests",
    remaining: "x-ratelimit-remaining-requests",
    reset: "x-ratelimit-reset-requests",
    daily: false,
  },
  {
    kind: "requests",
    remaining: "x-ratelimit-remaining",
    reset: "x-ratelimit-reset",
    daily: false,
  },
  {
    kind: "tokens",
    remaining: "x-ratelimit-remaining-tokens-day",
    reset: "x-ratelimit-reset-tokens-day",
    daily: true,
  },
  {
    kind: "tokens",
    remaining: "x-ratelimit-remaining-tokens-minute",
    reset: "x-ratelimit-reset-tokens-minute",
    daily: false,
  },
  {
    kind: "tokens",
    remaining: "x-ratelimit-remaining-tokens",
    reset: "x-ratelimit-reset-tokens",
    daily: false,
  },
];

/** Every limit window the answer's headers describe. */
export function readLimitWindows(
  headers: Headers,
  now = Date.now(),
): LimitWindow[] {
  const out: LimitWindow[] = [];
  for (const window of WINDOWS) {
    const remaining = count(headers.get(window.remaining));
    if (remaining === undefined) continue;
    const resetMs = parseReset(headers.get(window.reset), now);
    // A window longer than an hour that the name does not call daily is one
    // all the same (Groq's request window is a day).
    const daily = window.daily || (resetMs ?? 0) > 60 * 60 * 1000;
    out.push({ kind: window.kind, remaining, resetMs, daily });
  }
  return out;
}

/**
 * How long the service asked to wait before the next request, when the
 * headers say it: retry-after(-ms) first, else the reset of a spent window.
 */
export function reportedWaitMs(
  headers: Headers,
  now = Date.now(),
): number | undefined {
  const ms = count(headers.get("retry-after-ms"));
  if (ms !== undefined && ms > 0) return Math.round(ms);
  const retryAfter = headers.get("retry-after")?.trim();
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date) && date > now) return date - now;
  }
  return spentForMs(readLimitWindows(headers, now));
}

/**
 * Milliseconds until the windows allow another request, or undefined when
 * none is spent. A spent window without a reset waits a minute.
 */
export function spentForMs(windows: readonly LimitWindow[]) {
  let wait: number | undefined;
  for (const window of windows) {
    const spent =
      window.kind === "requests"
        ? window.remaining <= 0
        : window.remaining < TOKEN_FLOOR;
    if (!spent) continue;
    const ms = window.resetMs ?? 60_000;
    wait = Math.max(wait ?? 0, ms);
  }
  return wait === undefined ? undefined : Math.min(wait, MAX_REPORTED_WAIT_MS);
}

/** A refusal for a spent daily allowance, from its text. */
export function dailyLimitText(text: string) {
  return /(per[ _-]?day|\/day\b|\bdaily\b|\brpd\b|\btpd\b|requests? per day|tokens? per day|free-models-per-day)/i.test(
    text,
  );
}

/** Milliseconds until the next UTC midnight, when daily allowances reset. */
export function untilUtcMidnight(now = Date.now()) {
  const date = new Date(now);
  const next = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate() + 1,
  );
  return next - now;
}

/**
 * The group a model's limit belongs to when the service limits several
 * models together: OpenRouter counts its free models per account (20 a
 * minute, 50 or 1000 a day), so a spent free allowance holds for all of
 * them. Undefined when the model's limit is its own.
 */
export function sharedLimitGroup(ref: string) {
  if (/^openrouter:.+:free$/.test(ref)) return "openrouter:#free";
  return undefined;
}

/**
 * Whether one refusal spent the group's allowance rather than the model's:
 * OpenRouter names its free-model limits ("free-models-per-day").
 */
export function refusalSpentGroup(ref: string, text: string) {
  return sharedLimitGroup(ref) !== undefined && /free-models?-per/i.test(text);
}

/**
 * The wait after a refusal that named none: the base wait, doubled for each
 * refusal in a row (30 s, 1 min, 2 min, 4 min), at most ten minutes.
 */
export function escalatedWaitMs(baseMs: number, strikes: number) {
  const doubled = baseMs * 2 ** Math.max(0, Math.min(strikes, 6));
  return Math.min(doubled, 10 * 60 * 1000);
}
