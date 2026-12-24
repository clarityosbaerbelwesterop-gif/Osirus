import type { ReactNode } from "react";
import { AcceptInvitation } from "@/components/team/accept-invitation";
import { InvitePanel } from "@/components/team/invite-panel";
import { MemberList } from "@/components/team/member-list";
import { TeamFrame, type TeamPageId } from "@/components/team/team-frame";
import { TeamPlanView } from "@/components/team/team-plan";
import { TeamStart } from "@/components/team/team-start";
import type { MemberView, TeamView } from "@/lib/teams/types";
import type { TeamSurface } from "./team-surfaces";

// The team hub with made-up people, for the browser tests: the real
// components, no database.

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LEA = id(1);

const TEAM: TeamView = {
  id: id(100),
  name: "Nordlicht Möbelwerkstatt GmbH",
  plan: "business",
  seats: 6,
  state: "active",
  members: 4,
  periodEnd: "2099-01-20T09:00:00.000Z",
  cancelAtPeriodEnd: false,
  subscriptionLive: true,
  me: { userId: LEA, role: "owner", seated: true },
};

const MEMBERS: MemberView[] = [
  {
    userId: LEA,
    name: "Lea Nordmann",
    email: "lea@nordlicht.example",
    role: "owner",
    jobTitle: "Geschäftsführung",
    joinedAt: "2026-11-02T08:00:00.000Z",
    seated: true,
  },
  {
    userId: id(2),
    name: "Adam Wegener",
    email: "adam@nordlicht.example",
    role: "admin",
    jobTitle: "Büro und Einkauf",
    joinedAt: "2026-11-03T08:00:00.000Z",
    seated: true,
  },
  {
    userId: id(3),
    name: "Mia Sommerfeld-Hagenbuch",
    email: "mia.sommerfeld-hagenbuch@nordlicht.example",
    role: "member",
    jobTitle: "Vertrieb",
    joinedAt: "2026-11-05T08:00:00.000Z",
    seated: true,
  },
  {
    userId: id(4),
    name: "Tarik Aydin",
    email: "tarik@nordlicht.example",
    role: "member",
    jobTitle: null,
    joinedAt: "2026-11-09T08:00:00.000Z",
    seated: true,
  },
];

const frame = (current: TeamPageId, children: ReactNode) => (
  <TeamFrame team={TEAM} current={current}>
    {children}
  </TeamFrame>
);

export function TeamFixture({ surface }: { surface: TeamSurface }) {
  switch (surface) {
    case "team-start":
      return <TeamStart offered />;
    case "team-invitation":
      return (
        <TeamStart
          offered={false}
          invitation={
            <AcceptInvitation
              code="7K2M-9QXR-4TDB-HV3N"
              preview={{
                outcome: "open",
                teamName: "Nordlicht Möbelwerkstatt GmbH",
                role: "member",
                invitedBy: "Lea Nordmann",
              }}
            />
          }
        />
      );
    case "team-members":
      return frame(
        "members",
        <section
          className="card settings-group"
          aria-labelledby="members-heading"
        >
          <header className="team-section-head">
            <h2 id="members-heading">Mitglieder</h2>
            <p className="subtle tabular">4 von 6 Plätzen belegt</p>
          </header>
          <InvitePanel
            canInvite
            mailAvailable
            invitations={[
              {
                id: id(50),
                role: "member",
                email: "nora@nordlicht.example",
                createdAt: "2026-12-20T08:00:00.000Z",
                expiresAt: "2099-01-01T08:00:00.000Z",
                expired: false,
              },
            ]}
          />
          <MemberList team={TEAM} members={MEMBERS} />
        </section>,
      );
    case "team-plan":
      return frame(
        "plan",
        <TeamPlanView
          team={TEAM}
          leadName="Lea Nordmann"
          offered
          canPay
          canOpenPortal
          ownPlan={null}
          changed={false}
          points={{
            team: ["1,5× das Kontingent von Pro", "Bis zu 10 Routinen"],
            business: ["3× das Kontingent von Pro", "Bis zu 20 Routinen"],
          }}
        />,
      );
  }
}
