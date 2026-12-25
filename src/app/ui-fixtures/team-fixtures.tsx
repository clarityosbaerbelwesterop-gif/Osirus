import type { ReactNode } from "react";
import { AcceptInvitation } from "@/components/team/accept-invitation";
import { AwayStatus } from "@/components/team/away-status";
import { InvitePanel } from "@/components/team/invite-panel";
import { MemberList } from "@/components/team/member-list";
import { TaskBoard } from "@/components/team/task-board";
import { TaskPage } from "@/components/team/task-page";
import { TeamFrame, type TeamPageId } from "@/components/team/team-frame";
import { ChosenPlan, PlanSection } from "@/components/settings/plan-offer";
import { SettingsNav } from "@/components/settings/settings-nav";
import { PageFrame } from "@/components/shell/page-frame";
import { TeamPlanView } from "@/components/team/team-plan";
import { TeamStart } from "@/components/team/team-start";
import type { AbsenceView, TaskEvent, TaskView } from "@/lib/teams/task-types";
import type { MemberView, TeamView } from "@/lib/teams/types";
import type { TeamSurface } from "./team-surfaces";

// The team hub with made-up people, for the browser tests: the real
// components, no database.

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LEA = id(1);
const ADAM = id(2);
const MIA = id(3);
const TARIK = id(4);
/** The moment the previews are looked at. */
const NOW = new Date("2026-12-23T09:00:00.000Z");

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
    userId: ADAM,
    name: "Adam Wegener",
    email: "adam@nordlicht.example",
    role: "admin",
    jobTitle: "Büro und Einkauf",
    joinedAt: "2026-11-03T08:00:00.000Z",
    seated: true,
  },
  {
    userId: MIA,
    name: "Mia Sommerfeld-Hagenbuch",
    email: "mia.sommerfeld-hagenbuch@nordlicht.example",
    role: "member",
    jobTitle: "Vertrieb",
    joinedAt: "2026-11-05T08:00:00.000Z",
    seated: true,
  },
  {
    userId: TARIK,
    name: "Tarik Aydin",
    email: "tarik@nordlicht.example",
    role: "member",
    jobTitle: null,
    joinedAt: "2026-11-09T08:00:00.000Z",
    seated: true,
  },
];

const ABSENCES: AbsenceView[] = [
  { userId: MIA, until: "2099-01-06", cover: "handover", coverId: LEA },
];

const task = (n: number, title: string, rest: Partial<TaskView>): TaskView => ({
  id: id(200 + n),
  title,
  state: "open",
  priority: "normal",
  dueOn: null,
  assigneeId: null,
  updatedAt: "2026-12-22T15:20:00.000Z",
  comments: 0,
  reported: false,
  ...rest,
});

const TASKS: TaskView[] = [
  task(1, "Angebot für Familie Petersen vorbereiten", {
    state: "in_progress",
    priority: "high",
    dueOn: "2026-12-24",
    assigneeId: LEA,
    comments: 2,
    reported: true,
  }),
  task(2, "Liefertermine für die Eichenplatten klären", {
    state: "in_progress",
    assigneeId: ADAM,
    dueOn: "2027-01-08",
  }),
  task(3, "Reklamation Küchenfront: Antwort an den Kunden", {
    priority: "urgent",
    dueOn: "2026-12-21",
    assigneeId: LEA,
    comments: 1,
    reported: true,
  }),
  task(4, "Fotos vom fertigen Bücherregal auf die Webseite stellen", {
    assigneeId: TARIK,
  }),
  task(5, "Messestand für das Frühjahr anfragen", {
    assigneeId: MIA,
    dueOn: "2027-01-15",
  }),
  task(6, "Neue Preisliste für Tischplatten nach Holzart und Stärke", {}),
  task(7, "Abnahme Einbauschrank Lindenweg", {
    state: "blocked",
    assigneeId: TARIK,
    dueOn: "2026-12-23",
    comments: 3,
  }),
];

const REPORT = `## Vorbereitet

Aus der Aufgabe und den Kommentaren ergibt sich ein Angebot über **einen Esstisch** und **sechs Stühle** aus geölter Eiche. Zusammengestellt habe ich:

- Tisch 220 × 100 cm, geölt, mit abgerundeten Kanten
- sechs Stühle, Sitz gepolstert, Stoff nach Auswahl
- Lieferung und Aufbau in der Woche ab dem 18. Januar

## Noch offen

1. Der Preis der Stühle fehlt in der Aufgabe.
2. Ob die Familie den Tisch ausziehbar möchte, ist nicht beantwortet.

## Nächster Schritt

Preis der Stühle ergänzen, dann kann der Entwurf raus.

## Entwürfe

> Guten Tag Frau Petersen,
>
> vielen Dank für das Gespräch in der Werkstatt. Hier ist unser Vorschlag für Tisch und Stühle. Sagen Sie uns gern, ob der Tisch ausziehbar sein soll.`;

const event = (
  n: number,
  kind: TaskEvent["kind"],
  createdAt: string,
  rest: Partial<TaskEvent>,
): TaskEvent => ({
  id: id(300 + n),
  kind,
  byAi: false,
  actor: { id: null, name: null },
  from: { id: null, name: null },
  to: { id: null, name: null },
  fromState: null,
  toState: null,
  fields: [],
  body: null,
  createdAt,
  ...rest,
});
const lea = { id: LEA, name: "Lea Nordmann" };
const adam = { id: ADAM, name: "Adam Wegener" };
const mia = { id: MIA, name: "Mia Sommerfeld-Hagenbuch" };

const HISTORY: TaskEvent[] = [
  event(1, "created", "2026-12-18T10:12:00.000Z", { actor: adam, to: mia }),
  event(2, "comment", "2026-12-18T13:40:00.000Z", {
    actor: mia,
    body: "Frau Petersen war heute in der Werkstatt.\nTisch 220 × 100, geölte Eiche, dazu sechs Stühle. Den Preis der Stühle frage ich noch nach.",
  }),
  event(3, "state", "2026-12-18T13:41:00.000Z", {
    actor: mia,
    fromState: "open",
    toState: "in_progress",
  }),
  event(4, "report", "2026-12-22T15:19:00.000Z", {
    byAi: true,
    actor: mia,
    body: REPORT,
  }),
  event(5, "handover", "2026-12-22T15:19:00.000Z", {
    byAi: true,
    actor: mia,
    from: mia,
    to: lea,
  }),
  event(6, "comment", "2026-12-23T08:05:00.000Z", {
    actor: lea,
    body: "Danke, ich übernehme das heute.",
  }),
];

const frame = (current: TeamPageId, children: ReactNode) => (
  <TeamFrame team={TEAM} current={current}>
    {children}
  </TeamFrame>
);

const NO_PLAN = {
  label: "Free",
  status: null,
  periodEnd: null,
  cancelAtPeriodEnd: false,
  trialEligible: true,
  canManage: false,
  teamPlansOffered: true,
};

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
    case "team-tasks":
      return frame(
        "tasks",
        <>
          <AwayStatus
            members={MEMBERS}
            absence={undefined}
            covered={[
              {
                taskId: id(203),
                title: "Reklamation Küchenfront: Antwort an den Kunden",
                state: "open",
                outcome: "reported",
                colleagueId: null,
              },
              {
                taskId: id(202),
                title: "Liefertermine für die Eichenplatten klären",
                state: "in_progress",
                outcome: "handed_over",
                colleagueId: ADAM,
              },
            ]}
            now={NOW}
          />
          <TaskBoard
            team={TEAM}
            members={MEMBERS}
            absences={ABSENCES}
            tasks={TASKS}
            counts={{ mine: 2, all: TASKS.length }}
            view={{ all: true, done: false }}
            now={NOW}
          />
        </>,
      );
    case "team-task":
      return frame(
        "tasks",
        <TaskPage
          team={TEAM}
          members={MEMBERS}
          absences={ABSENCES}
          task={{
            id: id(201),
            title: "Angebot für Familie Petersen vorbereiten",
            detail:
              "Esstisch und Stühle für das neue Haus.\nBitte bis Weihnachten rausschicken, sie entscheiden zwischen den Jahren.",
            state: "in_progress",
            priority: "high",
            dueOn: "2026-12-24",
            assigneeId: LEA,
            createdBy: ADAM,
            createdAt: "2026-12-18T10:12:00.000Z",
            updatedAt: "2026-12-22T15:19:00.000Z",
            covering: false,
            message: {
              id: id(1_050),
              channelId: id(500),
              channelName: "Allgemein",
            },
          }}
          history={HISTORY}
          now={NOW}
        />,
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
          <MemberList team={TEAM} members={MEMBERS} absences={ABSENCES} />
        </section>,
      );
    case "plan-chosen":
      return (
        <PageFrame title="Einstellungen">
          <div className="settings">
            <SettingsNav />
            <div className="settings-body">
              <ChosenPlan id="pro" current={NO_PLAN} />
              <PlanSection current={NO_PLAN} />
            </div>
          </div>
        </PageFrame>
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
