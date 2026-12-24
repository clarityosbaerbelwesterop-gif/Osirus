// Billing and usage quotas: every number in one place.
//
// Owner decisions (2026-10-24): four paid monthly plans plus a free quota,
// and each plan has two budgets of model cost -- a rolling 5-hour window and a
// rolling 7-day window. An empty window means waiting until it refills;
// there is no top-up and no hard ban.
//
// The operator is a Kleinunternehmer under § 19 UStG: no VAT is charged, so
// there is no VAT and no Stripe Tax fee in the math, and Stripe Tax
// (automatic_tax) is off by default.
//
// Budgets are fixed USD amounts compared directly against the USD cost that
// UNOROUTER logs per call. There is no exchange-rate logic at runtime; the
// EUR budgets were converted to USD once, by hand:
//
//   net (EUR)    = price - (1.5 % * price + 0.25 EUR)   Stripe card fee
//   week (EUR)   = net / 4.333                         weeks per month
//   5h (EUR)     = week (rounded) / 5
//   USD          = EUR * 1.1253                        fixed, 1 EUR = 1.1253 USD
//   all values rounded to cents
//
//   plan        price  net     week EUR  5h EUR  ->  week USD  5h USD
//   Pro           20   19.45     4.49     0.90        5.05     1.01
//   Developer     50   49.00    11.31     2.26       12.73     2.54
//   Ultra 100    100   98.25    22.67     4.53       25.51     5.10
//   Ultra 200    200  196.75    45.41     9.08       51.10    10.22
//
// To change a budget, redo this derivation and update the table and the
// numbers below together.

/** Plans of one person. */
export const PERSONAL_PLANS = [
  "pro",
  "developer",
  "ultra_100",
  "ultra_200",
] as const;

/**
 * Plans of a company, priced per seat and month: the subscription's quantity
 * is the number of seats, and every member on a seat has the budgets that
 * follow from the price of one seat (planBudgets, the same formula).
 */
export const TEAM_PLANS = ["team", "business"] as const;
export type TeamPlan = (typeof TEAM_PLANS)[number];

export const PAID_PLANS = [...PERSONAL_PLANS, ...TEAM_PLANS] as const;
export type PaidPlan = (typeof PAID_PLANS)[number];
export type BillingPlan = PaidPlan | "free";

/** EUR per seat and month (owner's decision 2026-12-24). */
export const SEAT_PRICE_EUR: Record<TeamPlan, number> = {
  team: 30,
  business: 60,
};

/**
 * Both plans start at two seats (owner's decision 2026-12-24). The database
 * holds the same number (osirus.refresh_team_plan, migration 050): a
 * subscription with fewer seats opens no team.
 */
export const MIN_TEAM_SEATS = 2;
/** The most seats one team can book by itself. */
export const MAX_TEAM_SEATS = 200;

/**
 * Whether everyone is offered the team plans: on the pricing page, in the
 * app's plan screen, when starting a team and at checkout. Off until the hub
 * is released; owner accounts are always offered them. Members of a team are
 * entitled either way.
 */
export const TEAM_PLANS_PUBLIC: boolean = false;

/** What a person reads who asks for a number of seats that is not sold. */
export const SEAT_COUNT_MESSAGE = {
  too_few: `Team und Business gibt es ab ${MIN_TEAM_SEATS} Plätzen.`,
  too_many: `Mehr als ${MAX_TEAM_SEATS} Plätze buchen wir gern mit dir zusammen. Schreib uns kurz.`,
} as const;

/**
 * Free-plan model lock, enforced server-side in billing/enforce.ts.
 * TODO: wire to the central UNOROUTER model config once that lands (other PR);
 * until then these ids live here.
 */
export type FreePlanLimits = {
  /** Main (non-reviewer) models a free user may run. Empty = no restriction. */
  allowedModels: readonly string[];
  /** Most sub-agents one free run may start. */
  maxSubAgents: number;
  /** The only reviewer/checker (VERIFY role) model allowed. */
  reviewerModel: string;
};

/**
 * The free budgets are the owner's (2026-12-01): three times the earlier
 * proposal (0.25 USD / 7 days, 0.05 USD / 5 hours) once the answer and
 * prompt caches took most of the cost off a conversation. On free models
 * this is shared capacity; on the cheap models of freePlanLimits it is the
 * most a free person can cost.
 */
export const FREE_TIER_AMOUNTS_CONFIRMED = true;

/**
 * The share of a paid plan's net revenue (price minus Stripe's fee) that may
 * be spent on model calls, even when a customer uses the whole quota every
 * week. The rest is margin (owner's decision 2026-12-02, "ordentlich
 * Profit"): 60 % models, 40 % margin at full use. Customers rarely use all
 * of it, so the real margin is higher; OpenRouter's credit fee (about 5.5 %)
 * and hosting come out of the margin. Until 2026-12-02 the budgets were
 * 100 % of net revenue: a customer at full use cost what they paid.
 */
export const MODEL_SHARE_OF_NET = 0.6;

/** The fixed conversion and month length the budgets are derived with. */
export const BUDGET_DERIVATION = { usdPerEur: 1.1253, weeksPerMonth: 4.333 };

const cents = (value: number) => Math.round(value * 100 + 1e-9) / 100;

/** Stripe's fee for an EU card: 1.5 % plus 0.25 EUR. */
export function netRevenueEur(monthlyPriceEur: number) {
  return monthlyPriceEur - (0.015 * monthlyPriceEur + 0.25);
}

/** A paid plan's model budgets: MODEL_SHARE_OF_NET of its net revenue. */
export function planBudgets(monthlyPriceEur: number) {
  const weekEur = cents(
    (netRevenueEur(monthlyPriceEur) * MODEL_SHARE_OF_NET) /
      BUDGET_DERIVATION.weeksPerMonth,
  );
  const fiveHourEur = cents(weekEur / 5);
  return {
    weeklyBudgetUsd: cents(weekEur * BUDGET_DERIVATION.usdPerEur),
    fiveHourBudgetUsd: cents(fiveHourEur * BUDGET_DERIVATION.usdPerEur),
  };
}

export type PlanConfig = {
  /** Shown to users; the UI owns the final copy. */
  label: string;
  /** Price per month in EUR (what the Stripe price says; no VAT, § 19 UStG). */
  monthlyPriceEur: number;
  /** Model-cost budget in USD (UNOROUTER cost) per rolling 7 days. */
  weeklyBudgetUsd: number;
  /** Model-cost budget in USD (UNOROUTER cost) per rolling 5 hours. */
  fiveHourBudgetUsd: number;
  /** Env var holding the Stripe price id (price_...). Never a literal id. */
  priceEnv: string | null;
};

export const BILLING_CONFIG = {
  currency: "eur" as const,
  /**
   * Master switch for server-side quota enforcement. Independent of Stripe:
   * without STRIPE_SECRET_KEY users without a paid plan are simply on the
   * free plan (budgets and model lock still enforced); only Checkout,
   * Portal and upgrading need Stripe.
   */
  enforceQuotas: true,
  /**
   * Free quota, on by default (owner decision 2026-10-24): users without an
   * entitled subscription get the `free` budgets below. Emergency kill
   * switch: env OSIRUS_FREE_TIER_ENABLED=false (exactly) turns it off at
   * runtime; see freeTierEnabled().
   */
  freePlanEnabled: true,
  /**
   * Stripe Tax (automatic_tax) in Checkout. Off: the operator is a
   * Kleinunternehmer (§ 19 UStG) and charges no VAT. Turning it on also
   * needs an active tax registration in the Stripe Dashboard.
   */
  stripeAutomaticTax: false,
  /**
   * Note shown on the Checkout page and as the customer's invoice footer.
   * Set to null to show nothing.
   */
  taxNote: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet." as
    string | null,
  /**
   * Placeholder surcharge in USD added to every model call to cover Vercel
   * and Neon. 0 until the owner sets it.
   */
  infraBufferUsd: 0,
  /**
   * What a call to a free model (":free", zero-priced, trial credits) counts
   * against the 5-hour and weekly windows, in USD per million tokens. Free
   * models still use shared capacity and finite trial credit, so they are
   * metered like a cheap paid model instead of counting nothing.
   */
  freeModelShadowUsdPerMillion: { input: 0.1, output: 0.4 },
  windows: {
    fiveHourMs: 5 * 60 * 60 * 1000,
    weeklyMs: 7 * 24 * 60 * 60 * 1000,
  },
  /** Free days before the first charge of a first-ever Pro subscription. */
  proTrialDays: 7,
  /** Stripe subscription statuses that grant the plan's budgets. */
  entitledStatuses: ["active", "trialing"] as readonly string[],
  plans: {
    pro: {
      label: "Pro",
      monthlyPriceEur: 20,
      ...planBudgets(20),
      priceEnv: "STRIPE_PRICE_PRO",
    },
    developer: {
      label: "Developer",
      monthlyPriceEur: 50,
      ...planBudgets(50),
      priceEnv: "STRIPE_PRICE_DEVELOPER",
    },
    ultra_100: {
      label: "Ultra 100",
      monthlyPriceEur: 100,
      ...planBudgets(100),
      priceEnv: "STRIPE_PRICE_ULTRA_100",
    },
    ultra_200: {
      label: "Ultra 200",
      monthlyPriceEur: 200,
      ...planBudgets(200),
      priceEnv: "STRIPE_PRICE_ULTRA_200",
    },
    // Per seat. No price in the environment: the price is found at Stripe by
    // its lookup key (stripe.ts resolvePriceId).
    team: {
      label: "Team",
      monthlyPriceEur: SEAT_PRICE_EUR.team,
      ...planBudgets(SEAT_PRICE_EUR.team),
      priceEnv: null,
    },
    business: {
      label: "Business",
      monthlyPriceEur: SEAT_PRICE_EUR.business,
      ...planBudgets(SEAT_PRICE_EUR.business),
      priceEnv: null,
    },
    // Users without an entitled subscription, while the free tier is on.
    // Same mechanics as the paid plans: 5h + 7-day window, wait, no top-up.
    free: {
      label: "Free",
      monthlyPriceEur: 0,
      // Owner's decision 2026-12-01 (FREE_TIER_AMOUNTS_CONFIRMED).
      weeklyBudgetUsd: 0.75,
      fiveHourBudgetUsd: 0.15,
      priceEnv: null,
    },
  } satisfies Record<BillingPlan, PlanConfig>,
  /**
   * Free-plan model lock (server-side). TODO: move to the central UNOROUTER
   * config when it lands; keep the ids in sync until then.
   */
  freePlanLimits: {
    // The last two cost cents per million tokens on UnoRouter: what the free
    // plan runs on while UnoRouter is the only source (its free models are
    // not offered). The free budgets above bound what a person can spend.
    allowedModels: ["glm-5.3-flash", "gpt-5.6-luna", "grok-4.7"],
    maxSubAgents: 2,
    reviewerModel: "gpt-6.1-sol",
  } as FreePlanLimits,
};

export type BillingConfig = typeof BILLING_CONFIG;

export function isPaidPlan(value: unknown): value is PaidPlan {
  return (
    typeof value === "string" &&
    (PAID_PLANS as readonly string[]).includes(value)
  );
}

export function isTeamPlan(value: unknown): value is TeamPlan {
  return (
    typeof value === "string" &&
    (TEAM_PLANS as readonly string[]).includes(value)
  );
}

/** The paid plans from the smallest to the largest, by their price. */
export function paidPlansByPrice(): PaidPlan[] {
  return [...PAID_PLANS].sort(
    (a, b) =>
      BILLING_CONFIG.plans[a].monthlyPriceEur -
      BILLING_CONFIG.plans[b].monthlyPriceEur,
  );
}

/** Of two plans the one that gives more; a plan always beats none. */
export function largerPlan(
  a: BillingPlan | null,
  b: BillingPlan | null,
): BillingPlan | null {
  if (!a || !b) return a ?? b;
  return BILLING_CONFIG.plans[b].monthlyPriceEur >
    BILLING_CONFIG.plans[a].monthlyPriceEur
    ? b
    : a;
}

/**
 * Whether a number of seats can be booked: whole, and between the smallest
 * and the largest number the plans are sold with.
 */
export function seatCountProblem(
  seats: number,
): keyof typeof SEAT_COUNT_MESSAGE | null {
  if (!Number.isInteger(seats) || seats < MIN_TEAM_SEATS) return "too_few";
  return seats > MAX_TEAM_SEATS ? "too_many" : null;
}

/**
 * Whether users without a subscription get the free plan right now: on in
 * config and not killed by OSIRUS_FREE_TIER_ENABLED=false (exactly "false";
 * any other value, or unset, leaves it on).
 */
export function freeTierEnabled(
  config: Pick<BillingConfig, "freePlanEnabled"> = BILLING_CONFIG,
  envValue: string | undefined = process.env.OSIRUS_FREE_TIER_ENABLED,
) {
  return config.freePlanEnabled && envValue !== "false";
}

/**
 * Server-side: is the free plan on right now? For the landing CTA ("start
 * free") and anything else that must not offer a free quota while it is off.
 */
export function isFreeTierEnabled(): boolean {
  return freeTierEnabled();
}

/** USD charged against the quota for one model call's logged USD cost. */
export function callCostUsd(
  costUsd: number | null | undefined,
  config: Pick<BillingConfig, "infraBufferUsd"> = BILLING_CONFIG,
) {
  const usd =
    typeof costUsd === "number" && Number.isFinite(costUsd) && costUsd > 0
      ? costUsd
      : 0;
  return usd + config.infraBufferUsd;
}
