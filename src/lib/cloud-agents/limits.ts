// How many cloud agents of a person work at the same time, by plan. The one
// place for these numbers. What they may spend is the plan's budget, checked
// on every model call as for any other run.

/** At the same time, by the plan's name. */
const AT_ONCE: Record<string, number> = {
  free: 1,
  pro: 3,
  developer: 5,
  ultra_100: 10,
  ultra_200: 20,
  // Per seat: every member of a team has agents of their own.
  team: 4,
  business: 6,
};
/** A plan this table does not name (yet). */
const DEFAULT_AT_ONCE = 5;
/** Owners, and a deployment that does not meter: no plan, still a limit. */
const UNMETERED_AT_ONCE = 20;

/** The free plan's demo: this many starts in any 24 hours. */
export const DEMOS_PER_DAY = 1;

export type CloudAgentAllowance = {
  /** The plan's name; null for owners and where nothing is metered. */
  plan: string | null;
  atOnce: number;
  /** The free plan: a labelled demo on its models and its budget. */
  demo: boolean;
};

/** How many agents work at the same time in a plan, for the pages that sell it. */
export function cloudAgentsAtOnce(plan: string) {
  return Object.hasOwn(AT_ONCE, plan) ? AT_ONCE[plan]! : DEFAULT_AT_ONCE;
}

/** What a person may start, from what the gateway knows about their plan. */
export function cloudAgentAllowance(access: {
  freeOnly: boolean;
  /** Null for owners and where nothing is metered. */
  quota: { plan: string | null } | null;
}): CloudAgentAllowance {
  const plan = access.quota ? (access.quota.plan ?? "free") : null;
  return {
    plan,
    atOnce: plan === null ? UNMETERED_AT_ONCE : cloudAgentsAtOnce(plan),
    demo: access.freeOnly,
  };
}
