import "server-only";
import { isTeamPlan, type TeamPlan } from "../billing/config";
import { querySystem } from "../db/client";

// What a seat in a team gives a person: the team's plan, while the team is
// paid for and the person is among the members its seats cover. The database
// decides (osirus.holds_team_seat, migration 050); every place that asks for
// a person's plan reads it through quotaStatusFor or hasPaidAccess.

export type TeamSeat = { teamId: string; teamName: string; plan: TeamPlan };

/** The paid seat this person has, or null. Read as the system: the answer decides about the person, it is not shown to anyone. */
export async function teamSeatOf(userId: string): Promise<TeamSeat | null> {
  try {
    const rows = await querySystem<{ id: string; name: string; plan: string }>(
      `select t.id, t.name, t.plan
         from osirus.team_members m
         join osirus.teams t on t.id = m.team_id
        where m.user_id = $1::uuid
          and osirus.holds_team_seat(t.id, m.user_id)`,
      [userId],
    );
    const row = rows[0];
    return row && isTeamPlan(row.plan)
      ? { teamId: row.id, teamName: row.name, plan: row.plan }
      : null;
  } catch (error) {
    // Same as billing/store: tests without a database have no team either.
    if (
      !process.env.DATABASE_URL &&
      error instanceof Error &&
      /DATABASE_URL is not configured/i.test(error.message)
    )
      return null;
    throw error;
  }
}
