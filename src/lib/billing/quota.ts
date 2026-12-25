import {
  BILLING_CONFIG,
  callCostUsd,
  freeTierEnabled,
  isTeamPlan,
  largerPlan,
  type BillingConfig,
  type BillingPlan,
  type TeamPlan,
} from "./config";

// Pure quota math. A window is rolling: what counts is the cost of the calls
// made in the last `windowMs`. When the window is spent, it becomes usable
// again as soon as enough of its oldest calls age out to bring the spend back
// under the budget, and it is full again when its newest call ages out.

export type UsageCall = { at: Date; costUsd: number | null };

export type WindowName = "fiveHour" | "weekly";

export type WindowStatus = {
  window: WindowName;
  windowMs: number;
  budgetUsd: number;
  spentUsd: number;
  remainingUsd: number;
  exhausted: boolean;
  /** When the window has budget again (now when it already has). */
  availableAt: Date;
  /** Milliseconds until availableAt; 0 when usable now. */
  retryAfterMs: number;
  /** When every call in the window has aged out. */
  fullAt: Date;
};

export type QuotaStatus = {
  plan: BillingPlan | null;
  allowed: boolean;
  /** Why not allowed: no plan at all, or a window is spent. */
  reason: "ok" | "no_subscription" | "quota_exhausted";
  windows: WindowStatus[];
  /** Latest availableAt of the spent windows; null when allowed or no plan. */
  availableAt: Date | null;
  retryAfterMs: number;
  /**
   * True when a paid plan would lift the limit (free plan or no plan) and
   * Stripe is configured, so the UI offers waiting and upgrading side by
   * side. False on paid plans and while Stripe is not configured.
   */
  upgradeAvailable: boolean;
};

const round = (value: number) => Math.round(value * 1e6) / 1e6;

export function windowStatus(input: {
  window: WindowName;
  windowMs: number;
  budgetUsd: number;
  calls: UsageCall[];
  now: Date;
  config?: Pick<BillingConfig, "infraBufferUsd">;
}): WindowStatus {
  const now = input.now.getTime();
  const start = now - input.windowMs;
  const inWindow = input.calls
    .filter((call) => {
      const at = call.at.getTime();
      return at > start && at <= now;
    })
    .map((call) => ({
      at: call.at.getTime(),
      usd: callCostUsd(call.costUsd, input.config),
    }))
    .sort((a, b) => a.at - b.at);
  const spent = inWindow.reduce((sum, call) => sum + call.usd, 0);
  const exhausted = spent >= input.budgetUsd;

  let availableAt = now;
  if (exhausted) {
    // Age out the oldest calls until the spend is back under the budget.
    let remaining = spent;
    for (const call of inWindow) {
      remaining -= call.usd;
      if (remaining < input.budgetUsd) {
        availableAt = call.at + input.windowMs;
        break;
      }
    }
  }
  const newest = inWindow.at(-1);
  const fullAt = newest ? newest.at + input.windowMs : now;
  return {
    window: input.window,
    windowMs: input.windowMs,
    budgetUsd: input.budgetUsd,
    spentUsd: round(spent),
    remainingUsd: round(Math.max(0, input.budgetUsd - spent)),
    exhausted,
    availableAt: new Date(availableAt),
    retryAfterMs: Math.max(0, availableAt - now),
    fullAt: new Date(fullAt),
  };
}

export function quotaStatus(input: {
  plan: BillingPlan | null;
  calls: UsageCall[];
  now?: Date;
  config?: BillingConfig;
  /** Stripe configured, so a paid plan can be bought. Default true. */
  upgradable?: boolean;
}): QuotaStatus {
  const config = input.config ?? BILLING_CONFIG;
  const upgradable = input.upgradable ?? true;
  const now = input.now ?? new Date();
  if (!input.plan)
    return {
      plan: null,
      allowed: false,
      reason: "no_subscription",
      windows: [],
      availableAt: null,
      retryAfterMs: 0,
      upgradeAvailable: upgradable,
    };
  const upgradeAvailable = upgradable && input.plan === "free";
  const plan = config.plans[input.plan];
  const windows = [
    windowStatus({
      window: "fiveHour",
      windowMs: config.windows.fiveHourMs,
      budgetUsd: plan.fiveHourBudgetUsd,
      calls: input.calls,
      now,
      config,
    }),
    windowStatus({
      window: "weekly",
      windowMs: config.windows.weeklyMs,
      budgetUsd: plan.weeklyBudgetUsd,
      calls: input.calls,
      now,
      config,
    }),
  ];
  const spent = windows.filter((window) => window.exhausted);
  if (!spent.length)
    return {
      plan: input.plan,
      allowed: true,
      reason: "ok",
      windows,
      availableAt: null,
      retryAfterMs: 0,
      upgradeAvailable,
    };
  const availableAt = new Date(
    Math.max(...spent.map((window) => window.availableAt.getTime())),
  );
  return {
    plan: input.plan,
    allowed: false,
    reason: "quota_exhausted",
    windows,
    availableAt,
    retryAfterMs: Math.max(0, availableAt.getTime() - now.getTime()),
    upgradeAvailable,
  };
}

/**
 * The plan a person's own subscription row grants, or the free plan / nothing
 * when there is no entitled subscription. A team plan is not among them: it
 * pays for seats, and it counts for whoever sits on one, the person who pays
 * included (entitledPlan).
 */
export function effectivePlan(
  subscription: { plan: string | null; status: string } | null,
  config: BillingConfig = BILLING_CONFIG,
  freeTierEnv: string | undefined = process.env.OSIRUS_FREE_TIER_ENABLED,
): BillingPlan | null {
  if (
    subscription?.plan &&
    subscription.plan in config.plans &&
    subscription.plan !== "free" &&
    !isTeamPlan(subscription.plan) &&
    config.entitledStatuses.includes(subscription.status)
  )
    return subscription.plan as BillingPlan;
  return freeTierEnabled(config, freeTierEnv) ? "free" : null;
}

/**
 * The plan a person works on: the one of their own subscription or the one
 * of their seat in a team, whichever gives more. The two do not add up.
 */
export function entitledPlan(
  subscription: { plan: string | null; status: string } | null,
  seat: { plan: TeamPlan } | null,
): BillingPlan | null {
  return largerPlan(effectivePlan(subscription), seat?.plan ?? null);
}

/** JSON shape for the UI. */
export function serializeQuota(status: QuotaStatus) {
  return {
    plan: status.plan,
    allowed: status.allowed,
    reason: status.reason,
    availableAt: status.availableAt?.toISOString() ?? null,
    retryAfterSeconds: Math.ceil(status.retryAfterMs / 1000),
    upgradeAvailable: status.upgradeAvailable,
    windows: status.windows.map((window) => ({
      window: window.window,
      windowHours: window.windowMs / 3_600_000,
      budgetUsd: window.budgetUsd,
      spentUsd: window.spentUsd,
      remainingUsd: window.remainingUsd,
      exhausted: window.exhausted,
      availableAt: window.availableAt.toISOString(),
      retryAfterSeconds: Math.ceil(window.retryAfterMs / 1000),
      fullAt: window.fullAt.toISOString(),
    })),
  };
}

/**
 * What a person reads when a window is spent: which one, and the exact local
 * time (Berlin) it has budget again. Both windows are rolling, so this is the
 * moment enough of the oldest spend ages out, not a calendar reset.
 */
export function quotaMessageDe(status: QuotaStatus): string {
  if (status.reason === "no_subscription")
    return "Für Modelle ist ein aktiver Plan nötig.";
  if (status.allowed || !status.availableAt)
    return "Dein Kontingent ist verfügbar.";
  const spent = status.windows.filter((window) => window.exhausted);
  const names = spent.map((window) =>
    window.window === "fiveHour" ? "5-Stunden-Kontingent" : "Wochenkontingent",
  );
  const label =
    names.length > 1
      ? "5-Stunden- und Wochenkontingent"
      : (names[0] ?? "Kontingent");
  const at = status.availableAt;
  const sameDay =
    status.retryAfterMs < 20 * 60 * 60 * 1000 &&
    new Intl.DateTimeFormat("de-DE", {
      timeZone: "Europe/Berlin",
      day: "2-digit",
    }).format(at) ===
      new Intl.DateTimeFormat("de-DE", {
        timeZone: "Europe/Berlin",
        day: "2-digit",
      }).format(new Date(at.getTime() - status.retryAfterMs));
  const when = new Intl.DateTimeFormat("de-DE", {
    timeZone: "Europe/Berlin",
    ...(sameDay
      ? { hour: "2-digit", minute: "2-digit" }
      : {
          weekday: "long",
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        }),
  }).format(at);
  return `Dein ${label} ist aufgebraucht. Es füllt sich von selbst wieder auf: ab ${when} Uhr kannst du weiterarbeiten.${
    status.upgradeAvailable
      ? " Mit einem größeren Plan geht es sofort weiter."
      : ""
  }${
    // Own keys belong to every paid plan (byok/carry-on.ts).
    status.plan === "free"
      ? ""
      : " Mit einem eigenen Schlüssel arbeitest du sofort weiter: Einstellungen → Eigene Schlüssel."
  }`;
}
