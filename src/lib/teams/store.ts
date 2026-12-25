import "server-only";
import { isTeamPlan } from "../billing/config";
import { queryAs, querySystem } from "../db/client";
import { isOwnerUser } from "../gateway/owners";
import {
  hashInvitationCode,
  newInvitationCode,
  readInvitationCode,
} from "./invite-code";
import {
  INVITATION_DAYS,
  type GivenRole,
  type InvitationOutcome,
  type InvitationPreview,
  type InvitationView,
  type MemberView,
  type TeamRole,
  type TeamState,
  type TeamView,
} from "./types";

// Teams, their members and invitations. Every statement runs as the person
// who asks, so the policies of migration 050 decide what they see and may
// change; the checks in the routes only word the answer.

const iso = (value: string | Date) => new Date(value).toISOString();

const constraintOf = (error: unknown) =>
  (error as { constraint?: string } | null)?.constraint ?? null;

/** The team this person is in (one at a time), or null. */
export async function teamOf(userId: string): Promise<TeamView | null> {
  const [row] = await queryAs<{
    id: string;
    name: string;
    plan: string | null;
    seats: number;
    state: TeamState;
    current_period_end: string | Date | null;
    cancel_at_period_end: boolean;
    subscription_live: boolean;
    role: TeamRole;
    seated: boolean;
    members: number;
  }>(
    userId,
    `select t.id, t.name, t.plan, t.seats, t.state, t.current_period_end,
            t.cancel_at_period_end, t.subscription_live, m.role,
            osirus.holds_team_seat(t.id, m.user_id) as seated,
            (select count(*)::int from osirus.team_members c
              where c.team_id = t.id) as members
       from osirus.team_members m
       join osirus.teams t on t.id = m.team_id
      where m.user_id = $1::uuid`,
    [userId],
  );
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    plan: isTeamPlan(row.plan) ? row.plan : null,
    seats: row.seats,
    state: row.state,
    members: row.members,
    periodEnd: row.current_period_end ? iso(row.current_period_end) : null,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    subscriptionLive: row.subscription_live,
    me: { userId, role: row.role, seated: row.seated },
  };
}

/**
 * Start a team; whoever starts it leads it. Null when the person is in a
 * team already. An owner account's team opens without a subscription, so
 * the hub can be used before anyone buys it.
 */
export async function createTeam(
  userId: string,
  name: string,
): Promise<{ id: string } | null> {
  let created: { id: string } | undefined;
  try {
    [created] = await queryAs<{ id: string }>(
      userId,
      `insert into osirus.teams (name, owner_id) values ($1, $2::uuid)
       returning id`,
      [name, userId],
    );
  } catch (error) {
    const constraint = constraintOf(error);
    if (
      constraint === "teams_owner_key" ||
      constraint === "team_members_one_team"
    )
      return null;
    throw error;
  }
  if (created && (await isOwnerUser(userId)))
    await querySystem("select osirus.open_team_for_operator($1::uuid)", [
      userId,
    ]);
  return created ?? null;
}

export async function renameTeam(userId: string, teamId: string, name: string) {
  const rows = await queryAs<{ id: string }>(
    userId,
    "update osirus.teams set name = $2 where id = $1::uuid returning id",
    [teamId, name],
  );
  return rows.length > 0;
}

/** End a team with everything in it. False while its subscription runs. */
export async function dissolveTeam(userId: string, teamId: string) {
  const rows = await queryAs<{ id: string }>(
    userId,
    "delete from osirus.teams where id = $1::uuid returning id",
    [teamId],
  );
  return rows.length > 0;
}

/** Everyone in the team: the lead first, then in the order they joined. */
export async function listMembers(
  userId: string,
  teamId: string,
): Promise<MemberView[]> {
  const rows = await queryAs<{
    user_id: string;
    display_name: string | null;
    email: string | null;
    role: TeamRole;
    job_title: string | null;
    joined_at: string | Date;
    seated: boolean;
  }>(userId, "select * from osirus.team_roster($1::uuid)", [teamId]);
  return rows.map((row) => ({
    userId: row.user_id,
    name: row.display_name ?? "Ohne Namen",
    email: row.email,
    role: row.role,
    jobTitle: row.job_title,
    joinedAt: iso(row.joined_at),
    seated: row.seated,
  }));
}

export async function setMemberRole(
  userId: string,
  teamId: string,
  memberId: string,
  role: GivenRole,
) {
  const rows = await queryAs<{ user_id: string }>(
    userId,
    `update osirus.team_members set role = $3
      where team_id = $1::uuid and user_id = $2::uuid and role <> 'owner'
      returning user_id`,
    [teamId, memberId, role],
  );
  return rows.length > 0;
}

export async function setJobTitle(
  userId: string,
  teamId: string,
  memberId: string,
  jobTitle: string | null,
) {
  const rows = await queryAs<{ user_id: string }>(
    userId,
    `update osirus.team_members set job_title = $3
      where team_id = $1::uuid and user_id = $2::uuid returning user_id`,
    [teamId, memberId, jobTitle],
  );
  return rows.length > 0;
}

/** Remove a member, or leave (memberId = one's own). Never the lead. */
export async function removeMember(
  userId: string,
  teamId: string,
  memberId: string,
) {
  const rows = await queryAs<{ user_id: string }>(
    userId,
    `delete from osirus.team_members
      where team_id = $1::uuid and user_id = $2::uuid returning user_id`,
    [teamId, memberId],
  );
  return rows.length > 0;
}

/** The invitations nobody has accepted yet, newest first; for admins. */
export async function listInvitations(
  userId: string,
  teamId: string,
): Promise<InvitationView[]> {
  const rows = await queryAs<{
    id: string;
    role: GivenRole;
    email: string | null;
    created_at: string | Date;
    expires_at: string | Date;
    expired: boolean;
  }>(
    userId,
    `select id, role, email, created_at, expires_at,
            expires_at <= now() as expired
       from osirus.team_invitations
      where team_id = $1::uuid and accepted_at is null
      order by created_at desc
      limit 200`,
    [teamId],
  );
  return rows.map((row) => ({
    id: row.id,
    role: row.role,
    email: row.email,
    createdAt: iso(row.created_at),
    expiresAt: iso(row.expires_at),
    expired: row.expired,
  }));
}

/**
 * Invite one person. The code is returned here and never again. Null when
 * the database refuses: not an admin, the team is not active, or every seat
 * is taken.
 */
export async function createInvitation(
  userId: string,
  teamId: string,
  input: { role: GivenRole; email: string | null },
): Promise<{ code: string; invitation: InvitationView } | null> {
  const code = newInvitationCode();
  let row:
    | { id: string; created_at: string | Date; expires_at: string | Date }
    | undefined;
  try {
    [row] = await queryAs(
      userId,
      `insert into osirus.team_invitations
         (team_id, code_hash, role, email, invited_by, expires_at)
       values ($1::uuid, $2, $3, $4, $5::uuid,
               now() + make_interval(days => $6::int))
       returning id, created_at, expires_at`,
      [
        teamId,
        hashInvitationCode(code),
        input.role,
        input.email,
        userId,
        INVITATION_DAYS,
      ],
    );
  } catch (error) {
    // 42501: refused by the policy.
    if ((error as { code?: string } | null)?.code === "42501") return null;
    throw error;
  }
  return row
    ? {
        code,
        invitation: {
          id: row.id,
          role: input.role,
          email: input.email,
          createdAt: iso(row.created_at),
          expiresAt: iso(row.expires_at),
          expired: false,
        },
      }
    : null;
}

export async function withdrawInvitation(
  userId: string,
  teamId: string,
  invitationId: string,
) {
  const rows = await queryAs<{ id: string }>(
    userId,
    `delete from osirus.team_invitations
      where id = $1::uuid and team_id = $2::uuid returning id`,
    [invitationId, teamId],
  );
  return rows.length > 0;
}

const NO_INVITATION: InvitationPreview = {
  outcome: "invalid",
  teamName: null,
  role: null,
  invitedBy: null,
};

/** What an invitation is about, without accepting it. */
export async function previewInvitation(
  userId: string,
  code: string,
): Promise<InvitationPreview> {
  const known = readInvitationCode(code);
  if (!known) return NO_INVITATION;
  const [row] = await queryAs<{
    outcome: InvitationOutcome;
    team_name: string | null;
    role: GivenRole | null;
    invited_by: string | null;
  }>(userId, "select * from osirus.team_invitation($1)", [
    hashInvitationCode(known),
  ]);
  return row
    ? {
        outcome: row.outcome,
        teamName: row.team_name,
        role: row.role,
        invitedBy: row.invited_by,
      }
    : NO_INVITATION;
}

export async function joinTeam(
  userId: string,
  code: string,
): Promise<InvitationOutcome> {
  const known = readInvitationCode(code);
  if (!known) return "invalid";
  const [row] = await queryAs<{ outcome: InvitationOutcome }>(
    userId,
    "select outcome from osirus.join_team($1)",
    [hashInvitationCode(known)],
  );
  return row?.outcome ?? "invalid";
}
