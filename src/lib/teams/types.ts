import { MIN_TEAM_SEATS, type TeamPlan } from "../billing/team-plans";

// What the team hub shows, for the server and the browser. No server imports.

export type TeamRole = "owner" | "admin" | "member";
/** The roles a person can be given; the lead is whoever started the team. */
export const GIVEN_ROLES = ["admin", "member"] as const;
export type GivenRole = (typeof GIVEN_ROLES)[number];

export const ROLE_LABEL: Record<TeamRole, string> = {
  owner: "Leitung",
  admin: "Verwaltung",
  member: "Mitglied",
};

export const ROLE_HINT: Record<GivenRole, string> = {
  admin: "Lädt ein, entfernt Mitglieder und vergibt Rollen",
  member: "Arbeitet mit, verwaltet nichts",
};

export type TeamState =
  /** Seats were never bought. */
  | "new"
  | "active"
  /** Stripe could not collect the last payment. */
  | "payment_due"
  /** The subscription has fewer seats than the plans are sold with. */
  | "too_few_seats"
  | "ended";

export type TeamView = {
  id: string;
  name: string;
  plan: TeamPlan | null;
  seats: number;
  state: TeamState;
  members: number;
  periodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** Its subscription bills, or can bill again. */
  subscriptionLive: boolean;
  me: {
    userId: string;
    role: TeamRole;
    /** On a paid seat right now. */
    seated: boolean;
  };
};

export type MemberView = {
  userId: string;
  name: string;
  /** Shown to admins and to the person themselves. */
  email: string | null;
  role: TeamRole;
  jobTitle: string | null;
  joinedAt: string;
  seated: boolean;
};

export type InvitationView = {
  id: string;
  role: GivenRole;
  /** Whom it is for, as typed by whoever invited. */
  email: string | null;
  createdAt: string;
  expiresAt: string;
  expired: boolean;
};

export type InvitationOutcome =
  | "open"
  | "joined"
  | "already_member"
  | "invalid"
  | "used"
  | "expired"
  | "in_other_team"
  | "inactive"
  | "full";

export type InvitationPreview = {
  outcome: InvitationOutcome;
  teamName: string | null;
  role: GivenRole | null;
  invitedBy: string | null;
};

/** Why an invitation cannot be accepted, for the person holding it. */
export const JOIN_MESSAGE: Record<
  Exclude<InvitationOutcome, "open" | "joined">,
  string
> = {
  already_member: "Du bist schon in diesem Team.",
  invalid:
    "Diese Einladung gibt es nicht. Prüfe den Code oder lass dir einen neuen Link schicken.",
  used: "Diese Einladung wurde schon benutzt. Jeder Link gilt für eine Person; lass dir einen neuen schicken.",
  expired:
    "Diese Einladung ist abgelaufen. Lass dir vom Team einen neuen Link schicken.",
  in_other_team:
    "Du bist schon in einem anderen Team. Zurzeit kann eine Person nur in einem Team sein; verlass zuerst das andere.",
  inactive:
    "Dieses Team ist gerade nicht aktiv. Sag der Leitung Bescheid, sie sieht unter „Team“, was fehlt.",
  full: "In diesem Team ist kein Platz mehr frei. Die Leitung kann Plätze dazubuchen, danach gilt dein Link weiter.",
};

/** How long an invitation can be accepted. */
export const INVITATION_DAYS = 7;

export const canManage = (role: TeamRole) => role !== "member";

/** Whether new work can be started in the team, by this person, right now. */
export const canWork = (team: Pick<TeamView, "state" | "me">) =>
  team.state === "active" && team.me.seated;

/** What keeps a team from working, in one sentence for the person reading. */
export function teamNotice(team: TeamView): string | null {
  const lead = team.me.role === "owner";
  switch (team.state) {
    case "new":
      return lead
        ? "Buche Plätze, dann kannst du dein Team einladen."
        : "Dieses Team hat noch keine Plätze gebucht.";
    case "payment_due":
      return lead
        ? "Die letzte Zahlung ist offen. Bis sie da ist, ruht das Team: alles bleibt lesbar, aber niemand kann etwas ändern. Prüfe deine Zahlungsart unter „Abo und Rechnungen verwalten“."
        : "Das Team ruht gerade, weil eine Zahlung offen ist. Alles bleibt lesbar; die Leitung kann das klären.";
    case "too_few_seats":
      return lead
        ? `Dein Abo hat weniger als ${MIN_TEAM_SEATS} Plätze. Team und Business gibt es ab ${MIN_TEAM_SEATS} Plätzen; buche welche dazu, dann geht es weiter.`
        : "Das Team ruht gerade, weil zu wenige Plätze gebucht sind. Die Leitung kann das ändern.";
    case "ended":
      return lead
        ? "Das Abo deines Teams ist beendet. Alles bleibt lesbar; mit neu gebuchten Plätzen geht es weiter."
        : "Das Abo dieses Teams ist beendet. Alles bleibt lesbar.";
    case "active":
      if (!team.me.seated)
        return "Für dich ist gerade kein Platz gebucht. Du kannst alles lesen; damit du wieder mitarbeiten kannst, braucht das Team einen Platz mehr.";
      return null;
  }
}
