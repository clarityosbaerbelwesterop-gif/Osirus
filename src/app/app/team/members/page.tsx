import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { InvitePanel } from "@/components/team/invite-panel";
import { MemberList } from "@/components/team/member-list";
import { TeamFrame } from "@/components/team/team-frame";
import { mailConfigured } from "@/lib/mail/send";
import { requireProductSession } from "@/lib/product/session";
import { listAbsences } from "@/lib/teams/absence";
import { listInvitations, listMembers, teamOf } from "@/lib/teams/store";
import { canManage } from "@/lib/teams/types";
import { seatUse } from "@/lib/teams/words";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Mitglieder" };

export default async function TeamMembersPage() {
  const { identity } = await requireProductSession();
  const team = await teamOf(identity.userId);
  if (!team) redirect("/app/team" as Route);
  const admin = canManage(team.me.role);
  const [members, absences, invitations] = await Promise.all([
    listMembers(identity.userId, team.id),
    listAbsences(identity.userId, team.id),
    admin ? listInvitations(identity.userId, team.id) : [],
  ]);
  const active = team.state === "active";
  const full = active && members.length >= team.seats;
  return (
    <TeamFrame team={team} current="members">
      <section
        className="card settings-group"
        aria-labelledby="members-heading"
      >
        <header className="team-section-head">
          <h2 id="members-heading">Mitglieder</h2>
          {team.seats ? (
            <p className="subtle tabular">
              {seatUse(members.length, team.seats)}
            </p>
          ) : null}
        </header>
        {admin && full ? (
          <p className="notice">
            {team.me.role === "owner"
              ? "Alle Plätze sind belegt. Buche unter „Plan“ einen dazu, dann kannst du wieder einladen."
              : "Alle Plätze sind belegt. Wer das Team leitet, kann welche dazubuchen."}
          </p>
        ) : null}
        {admin ? (
          <InvitePanel
            invitations={invitations}
            canInvite={active && !full}
            mailAvailable={mailConfigured()}
          />
        ) : null}
        <MemberList team={team} members={members} absences={absences} />
      </section>
    </TeamFrame>
  );
}
