// How long and how far one session goes. Keyed by the name of the plan; a
// name that is not here counts as Pro, so a plan added elsewhere works.

export type LiveLimits = {
  demo: boolean;
  /** Decisions of the model, each at most one action. */
  steps: number;
  /** From the first picture; the machine itself ends shortly after. */
  minutes: number;
  /** Model cost on the plan's budget in USD. The person's own key costs 0. */
  costUsd: number;
};

const PRO: LiveLimits = { demo: false, steps: 60, minutes: 15, costUsd: 0.25 };

const LIMITS: Record<string, LiveLimits> = {
  free: { demo: true, steps: 15, minutes: 4, costUsd: 0.03 },
  pro: PRO,
  developer: { demo: false, steps: 100, minutes: 20, costUsd: 0.6 },
  ultra_100: { demo: false, steps: 160, minutes: 30, costUsd: 1.2 },
  ultra_200: { demo: false, steps: 240, minutes: 40, costUsd: 2.5 },
  // Per seat of a team.
  team: { demo: false, steps: 80, minutes: 15, costUsd: 0.35 },
  business: { demo: false, steps: 120, minutes: 25, costUsd: 0.75 },
};

export function liveLimits(
  plan: string | null | undefined,
  owner = false,
): LiveLimits {
  if (owner) return LIMITS.ultra_200;
  if (!plan) return LIMITS.free;
  return Object.hasOwn(LIMITS, plan) ? LIMITS[plan] : PRO;
}

/** The free demo: one session in this many hours, counted from its start. */
export const DEMO_EVERY_HOURS = 24;

export type LimitReached = "steps" | "time" | "cost";

export const LIMIT_SENTENCES: Record<LimitReached, string> = {
  steps:
    "Diese Sitzung hat ihre Höchstzahl an Schritten erreicht. Für mehr startest du eine neue.",
  time: "Die Zeit dieser Sitzung ist um. Für mehr startest du eine neue.",
  cost: "Das Budget dieser Sitzung ist aufgebraucht. Für mehr startest du eine neue.",
};

export const DEMO_LIMIT_SENTENCES: Record<LimitReached, string> = {
  steps:
    "Die Demo von Osirus Live hat ihre Höchstzahl an Schritten erreicht. In den bezahlten Plänen geht es viel weiter.",
  time: "Die Zeit der Demo von Osirus Live ist um. In den bezahlten Plänen hast du viel länger.",
  cost: "Das Budget der Demo von Osirus Live ist aufgebraucht. In den bezahlten Plänen geht es viel weiter.",
};

export type Spent = { steps: number; costUsd: number; endsAt: number | null };

/** Which limit is reached, if any. */
export function limitReached(
  limits: Pick<LiveLimits, "steps" | "costUsd">,
  spent: Spent,
  now: number,
): LimitReached | null {
  if (spent.endsAt !== null && now >= spent.endsAt) return "time";
  if (spent.steps >= limits.steps) return "steps";
  if (spent.costUsd >= limits.costUsd) return "cost";
  return null;
}
