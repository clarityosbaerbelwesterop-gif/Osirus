/** The previews of the team hub (team-fixtures.tsx). */
export const TEAM_SURFACES = [
  "team-start",
  "team-invitation",
  "team-tasks",
  "team-task",
  "team-members",
  "team-plan",
  "plan-chosen",
] as const;
export type TeamSurface = (typeof TEAM_SURFACES)[number];

export const isTeamSurface = (surface: string): surface is TeamSurface =>
  (TEAM_SURFACES as readonly string[]).includes(surface);
