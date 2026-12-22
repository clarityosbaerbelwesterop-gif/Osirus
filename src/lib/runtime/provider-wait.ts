import type { StageOutcome } from "../arms/types";

// A run that waits for the model provider: how long, for how many times,
// and what the person reads meanwhile. A refused call did no work and
// failed at none, so it costs neither a step nor an attempt.

export type ProviderWait = {
  reason: string;
  /** Refusals in a row. */
  count: number;
};

/** The waits of a provider that names no time: 1, 2, 4, 8, then 15 min. */
const LONGEST_BACKOFF_SECONDS = 15 * 60;
/** Refused this often in a row (about a day), the run ends. */
const MAX_WAITS = 100;
/** A wait this long is said each time, a shorter one only at its start. */
const WORTH_SAYING_SECONDS = 5 * 60;

/** Whether a stage is parked because the model provider refused. */
export function waitsForProvider(
  outcome: StageOutcome,
): outcome is Extract<StageOutcome, { kind: "BLOCKED" }> {
  return outcome.kind === "BLOCKED" && outcome.reason.startsWith("provider_");
}

export function readProviderWait(value: unknown): ProviderWait | null {
  if (!value || typeof value !== "object") return null;
  const { reason, count } = value as Partial<ProviderWait>;
  return typeof reason === "string" && typeof count === "number"
    ? { reason, count }
    : null;
}

function duration(seconds: number) {
  const minutes = Math.ceil(seconds / 60);
  if (minutes <= 1) return "in etwa einer Minute";
  if (minutes < 90) return `in etwa ${minutes} Minuten`;
  return `in etwa ${Math.round(minutes / 60)} Stunden`;
}

/** What the person reads while the run waits. */
export function waitLine(reason: string, seconds: number) {
  const when = duration(seconds);
  if (reason === "provider_quota_exhausted")
    return `Dein Kontingent ist aufgebraucht. Der Lauf wartet und prüft es ${when} wieder.`;
  if (reason === "provider_rate_limited")
    return `Der Modellanbieter ist ausgelastet. Der Lauf wartet und geht ${when} von selbst weiter.`;
  return `Der Modellanbieter antwortet gerade nicht. Der Lauf wartet und versucht es ${when} noch einmal.`;
}

/**
 * The wait after a refusal: at least what the provider asked for, longer
 * with every refusal in a row, and an end when it never takes the run.
 */
export function providerWait(
  outcome: Extract<StageOutcome, { kind: "BLOCKED" }>,
  before: ProviderWait | null,
): { outcome: StageOutcome; wait: ProviderWait; line: string | null } {
  const count = before?.reason === outcome.reason ? before.count + 1 : 1;
  const wait = { reason: outcome.reason, count };
  if (count > MAX_WAITS)
    return {
      wait,
      line: null,
      outcome: {
        kind: "FAILED",
        failureClass: outcome.reason,
        error: `The model provider refused ${MAX_WAITS} times in a row (${outcome.reason}).`,
        retryable: false,
      },
    };
  const seconds = Math.max(
    outcome.retryAfterSeconds,
    Math.min(LONGEST_BACKOFF_SECONDS, 60 * 2 ** Math.min(count - 1, 10)),
  );
  return {
    wait,
    line:
      count === 1 || seconds >= WORTH_SAYING_SECONDS
        ? waitLine(outcome.reason, seconds)
        : null,
    outcome: { ...outcome, retryAfterSeconds: seconds },
  };
}
