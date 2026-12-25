import { describe, expect, it } from "vitest";
import { ROUTINE_LIMITS } from "../src/lib/agents/routines";
import {
  BILLING_CONFIG,
  isPaidPlan,
  isTeamPlan,
  largerPlan,
  MAX_TEAM_SEATS,
  MIN_TEAM_SEATS,
  PAID_PLANS,
  paidPlansByPrice,
  PERSONAL_PLANS,
  planBudgets,
  SEAT_COUNT_MESSAGE,
  SEAT_PRICE_EUR,
  seatCountProblem,
  TEAM_PLANS,
  TEAM_PLANS_PUBLIC,
} from "../src/lib/billing/config";
import { effectivePlan, entitledPlan } from "../src/lib/billing/quota";
import { lookupKeyFor, planForPrice } from "../src/lib/billing/stripe";
import { CODE_MODES } from "../src/lib/gateway/code-modes";

// The two plans sold per seat, and the promise that adding them changed
// nothing for the plans of one person.

describe("the plans that existed before", () => {
  // Written out as they were on 2026-12-24, before the team plans: a change
  // of the formula, a price or a budget has to be made here on purpose.
  const BEFORE = {
    pro: [20, 3.03, 0.61, "STRIPE_PRICE_PRO"],
    developer: [50, 7.64, 1.53, "STRIPE_PRICE_DEVELOPER"],
    ultra_100: [100, 15.3, 3.06, "STRIPE_PRICE_ULTRA_100"],
    ultra_200: [200, 30.65, 6.13, "STRIPE_PRICE_ULTRA_200"],
    free: [0, 0.75, 0.15, null],
  } as const;

  it("keep their price, their budgets and their Stripe price to the cent", () => {
    for (const [plan, [price, week, fiveHours, priceEnv]] of Object.entries(
      BEFORE,
    )) {
      const config = BILLING_CONFIG.plans[plan as keyof typeof BEFORE];
      expect(config.monthlyPriceEur, plan).toBe(price);
      expect(config.weeklyBudgetUsd, plan).toBe(week);
      expect(config.fiveHourBudgetUsd, plan).toBe(fiveHours);
      expect(config.priceEnv, plan).toBe(priceEnv);
    }
    expect(PERSONAL_PLANS).toEqual([
      "pro",
      "developer",
      "ultra_100",
      "ultra_200",
    ]);
  });

  it("keep their order when a person has more than one", () => {
    const order = paidPlansByPrice().filter((plan) => !isTeamPlan(plan));
    expect(order).toEqual(["pro", "developer", "ultra_100", "ultra_200"]);
  });
});

describe("the plans per seat", () => {
  it("cost 30 and 60 EUR per seat, with budgets from the same formula", () => {
    expect(SEAT_PRICE_EUR).toEqual({ team: 30, business: 60 });
    for (const plan of TEAM_PLANS) {
      const config = BILLING_CONFIG.plans[plan];
      expect(config.monthlyPriceEur).toBe(SEAT_PRICE_EUR[plan]);
      expect({
        weeklyBudgetUsd: config.weeklyBudgetUsd,
        fiveHourBudgetUsd: config.fiveHourBudgetUsd,
      }).toEqual(planBudgets(SEAT_PRICE_EUR[plan]));
    }
    expect(BILLING_CONFIG.plans.team.weeklyBudgetUsd).toBe(4.57);
    expect(BILLING_CONFIG.plans.business.weeklyBudgetUsd).toBe(9.17);
  });

  it("are found at Stripe by the lookup keys their prices carry", () => {
    expect(TEAM_PLANS).toEqual(["team", "business"]);
    expect(TEAM_PLANS.map(lookupKeyFor)).toEqual([
      "osirus_team_monthly_eur",
      "osirus_business_monthly_eur",
    ]);
    // Never through the environment: there is no variable for them.
    expect(
      TEAM_PLANS.map((plan) => BILLING_CONFIG.plans[plan].priceEnv),
    ).toEqual([null, null]);
    expect(planForPrice("price_unknown", {})).toBeNull();
  });

  it("are not offered to everyone until the lead releases them", () => {
    expect(TEAM_PLANS_PUBLIC).toBe(false);
  });

  it("start at two seats, with a plain sentence for fewer or too many", () => {
    expect(MIN_TEAM_SEATS).toBe(2);
    for (const seats of [-1, 0, 1, 1.5, Number.NaN])
      expect(seatCountProblem(seats), String(seats)).toBe("too_few");
    expect(seatCountProblem(2)).toBeNull();
    expect(seatCountProblem(MAX_TEAM_SEATS)).toBeNull();
    expect(seatCountProblem(MAX_TEAM_SEATS + 1)).toBe("too_many");
    expect(SEAT_COUNT_MESSAGE.too_few).toBe(
      "Team und Business gibt es ab 2 Plätzen.",
    );
  });
});

describe("what a plan opens", () => {
  it("counts a team plan through a seat only, never through paying for it", () => {
    const paying = { plan: "business", status: "active" };
    expect(effectivePlan(paying, undefined, "true")).toBe("free");
    expect(effectivePlan(paying, undefined, "false")).toBeNull();
    expect(entitledPlan(paying, { plan: "business" })).toBe("business");
  });

  it("gives a person with their own plan and a seat the larger of the two", () => {
    const own = (plan: string) => ({ plan, status: "active" });
    expect(entitledPlan(own("pro"), { plan: "team" })).toBe("team");
    expect(entitledPlan(own("developer"), { plan: "team" })).toBe("developer");
    expect(entitledPlan(own("developer"), { plan: "business" })).toBe(
      "business",
    );
    expect(entitledPlan(own("ultra_200"), { plan: "business" })).toBe(
      "ultra_200",
    );
    // An ended plan of one's own does not stand in the way of the seat.
    expect(
      entitledPlan({ plan: "ultra_200", status: "canceled" }, { plan: "team" }),
    ).toBe("team");
    expect(largerPlan(null, "team")).toBe("team");
    expect(largerPlan("free", null)).toBe("free");
  });

  it("is known for every paid plan wherever a plan has a table of its own", () => {
    for (const plan of PAID_PLANS) {
      expect(isPaidPlan(plan)).toBe(true);
      expect(ROUTINE_LIMITS[plan].hourly, plan).toBe(true);
      expect(ROUTINE_LIMITS[plan].routines, plan).toBeGreaterThanOrEqual(
        ROUTINE_LIMITS.pro.routines,
      );
      // Code's combined mode belongs to every paid plan.
      expect(CODE_MODES.hybrid.plans, plan).toContain(plan);
    }
    // The largest mode stays with the two largest plans.
    expect(CODE_MODES.ultra.plans).toEqual(["ultra_100", "ultra_200"]);
  });
});
