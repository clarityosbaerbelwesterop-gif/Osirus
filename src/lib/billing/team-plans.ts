// The plans sold per seat: what a seat costs, how many there must be, and
// whether everyone may book them yet. A file of its own, without imports, so
// that the browser can read these few numbers without the rest of the
// billing configuration; config.ts passes them on to the server.

/**
 * Plans of a company, priced per seat and month: the subscription's quantity
 * is the number of seats, and every member on a seat has the budgets that
 * follow from the price of one seat (planBudgets, the same formula).
 */
export const TEAM_PLANS = ["team", "business"] as const;
export type TeamPlan = (typeof TEAM_PLANS)[number];

export const TEAM_PLAN_LABEL: Record<TeamPlan, string> = {
  team: "Team",
  business: "Business",
};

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
 * app's plan screen, when starting a team and at checkout. Released on
 * 2026-12-25 (owner's decision). Set to false, new bookings stop for all but
 * owner accounts; members of a team are entitled either way, and whoever has
 * booked seats can go on changing them.
 */
export const TEAM_PLANS_PUBLIC: boolean = true;

/** The plans a contract can be for, as the cancellation page names them. */
export const SOLD_PLANS = TEAM_PLANS_PUBLIC
  ? "Pro, Developer, Ultra, Team oder Business"
  : "Pro, Developer oder Ultra";

/** What a person reads who asks for a number of seats that is not sold. */
export const SEAT_COUNT_MESSAGE = {
  too_few: `Team und Business gibt es ab ${MIN_TEAM_SEATS} Plätzen.`,
  too_many: `Mehr als ${MAX_TEAM_SEATS} Plätze buchen wir gern mit dir zusammen. Schreib uns kurz.`,
} as const;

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
