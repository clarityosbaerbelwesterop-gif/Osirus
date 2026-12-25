import "server-only";
import type { Route } from "next";
import { PLANS, planById, type PlanId } from "@/components/marketing/plans";
import { isTeamPlan, TEAM_PLAN_LABEL, type TeamPlan } from "../billing/config";
import { SEAT_PRICE_EUR } from "../billing/team-plans";
import { readInvitationCode } from "../teams/invite-code";

// What a person came for before they were signed in: a plan they chose on
// the pricing page, or the invitation of a team. It travels in the address,
// through sign-up, sign-in, GitHub and the consent page, and nothing is
// stored in the browser for it. Only what is known here is carried on: a
// name from the plan list or a well-formed code, never an address, so a
// link cannot send anyone elsewhere.

export type WayOn = {
  /** As it is written in the address: "plan=pro". */
  query: string;
} & (
  | { kind: "plan"; plan: PlanId }
  | { kind: "team"; plan: TeamPlan }
  | { kind: "invitation"; code: string }
);

type Params = URLSearchParams | Record<string, string | string[] | undefined>;

export function wayOn(params: Params): WayOn | null {
  const read = (name: string) => {
    const value =
      params instanceof URLSearchParams ? params.get(name) : params[name];
    return typeof value === "string" ? value : undefined;
  };
  // /app/team?code= is the invitation's own page; its reader may have to
  // confirm new terms first.
  const code = readInvitationCode(read("einladung") ?? read("code"));
  if (code) return { kind: "invitation", code, query: `einladung=${code}` };
  const plan = read("plan");
  if (isTeamPlan(plan)) return { kind: "team", plan, query: `plan=${plan}` };
  const personal = planById(plan);
  return personal
    ? { kind: "plan", plan: personal.id, query: `plan=${personal.id}` }
    : null;
}

/** An address inside the way through sign-in, with what the person came for. */
export function carry(path: string, way: WayOn | null) {
  if (!way) return path as Route;
  return `${path}${path.includes("?") ? "&" : "?"}${way.query}` as Route;
}

/** Where it ends: /app sends the person here. */
export function destination(way: WayOn): Route {
  if (way.kind === "invitation") return `/app/team?code=${way.code}` as Route;
  return (
    way.kind === "team"
      ? `/app/team?plan=${way.plan}`
      : `/app/settings?plan=${way.plan}`
  ) as Route;
}

/** What sign-up says about it. */
export function wayOnNote(way: WayOn | null): string | null {
  if (!way) return null;
  if (way.kind === "invitation")
    return "Danach zeigen wir dir die Einladung in dein Team.";
  if (way.kind === "team")
    return `Dein Plan: ${TEAM_PLAN_LABEL[way.plan]}, ${SEAT_PRICE_EUR[way.plan]} € je Platz und Monat. Danach legst du dein Team an und buchst die Plätze.`;
  const plan = PLANS.find((one) => one.id === way.plan)!;
  return `Dein Plan: ${plan.name}, ${plan.price} im Monat. Danach geht es weiter zur Zahlung.`;
}
