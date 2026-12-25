import "server-only";
import {
  SEAT_COUNT_MESSAGE,
  seatCountProblem,
  TEAM_PLANS_PUBLIC,
} from "../billing/config";
import { isOwnerUser } from "../gateway/owners";
import { teamOf } from "./store";

// Who may start a team and book seats for it.

/** Whether this person is offered the team plans: everyone, or owner accounts while they are switched off. */
export async function teamPlansOffered(userId: string): Promise<boolean> {
  return TEAM_PLANS_PUBLIC || (await isOwnerUser(userId));
}

export type Refusal = { status: number; error: string; message: string };

/** Why this person cannot book this many seats, or null when they can. */
export async function seatOrderRefusal(
  userId: string,
  seats: number,
): Promise<Refusal | null> {
  const problem = seatCountProblem(seats);
  if (problem)
    return {
      status: 400,
      error: `${problem}_seats`,
      message: SEAT_COUNT_MESSAGE[problem],
    };
  const [team, offered] = await Promise.all([
    teamOf(userId),
    teamPlansOffered(userId),
  ]);
  // Whoever has booked seats once can always change them.
  if (!offered && !team?.subscriptionLive)
    return {
      status: 403,
      error: "team_plans_closed",
      message: "Team und Business sind gerade nicht buchbar.",
    };
  if (team?.me.role !== "owner")
    return {
      status: 409,
      error: "not_the_lead",
      message: team
        ? "Plätze bucht, wer das Team leitet."
        : "Leg zuerst dein Team an, dann kannst du Plätze buchen.",
    };
  if (team.members > seats)
    return {
      status: 409,
      error: "seats_below_members",
      message: `Dein Team hat ${team.members} Mitglieder. Entferne zuerst jemanden oder buche mindestens ${team.members} Plätze.`,
    };
  return null;
}
