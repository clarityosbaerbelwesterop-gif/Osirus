import "server-only";
import { json } from "../product/api";
import { teamOf } from "./store";
import { canManage, type TeamView } from "./types";

// Shared by the team routes. A route never takes a team from the request:
// it is always the one the caller is in.

export function refuse(status: number, error: string, message: string) {
  return json({ error, message }, status);
}

export const NO_TEAM = () =>
  refuse(404, "no_team", "Du bist gerade in keinem Team.");

export const ADMINS_ONLY = () =>
  refuse(
    403,
    "admins_only",
    "Das dürfen nur Leitung und Verwaltung des Teams.",
  );

type Found = { ok: true; team: TeamView } | { ok: false; response: Response };

/** The caller's team, or the answer for somebody without one. */
export async function callersTeam(userId: string): Promise<Found> {
  const team = await teamOf(userId);
  return team ? { ok: true, team } : { ok: false, response: NO_TEAM() };
}

/** The caller's team when they may manage it. */
export async function managedTeam(userId: string): Promise<Found> {
  const found = await callersTeam(userId);
  if (!found.ok) return found;
  return canManage(found.team.me.role)
    ? found
    : { ok: false, response: ADMINS_ONLY() };
}
