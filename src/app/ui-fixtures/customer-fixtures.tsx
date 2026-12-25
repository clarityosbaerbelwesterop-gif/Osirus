import type { ReactNode } from "react";
import { CustomerFiles } from "@/components/team/customers/customer-files";
import { CustomerList } from "@/components/team/customers/customer-list";
import { CustomerPage } from "@/components/team/customers/customer-page";
import { DealBoard } from "@/components/team/customers/deal-board";
import { TaskPage } from "@/components/team/task-page";
import { TeamFrame, type TeamPageId } from "@/components/team/team-frame";
import {
  DEAL_PHASES,
  type ContactView,
  type CustomerRow,
  type CustomerView,
  type DealView,
  type HistoryEntry,
  type PhaseTotals,
} from "@/lib/teams/customer-types";
import type { AbsenceView, TaskView } from "@/lib/teams/task-types";
import type { MemberView, TeamView } from "@/lib/teams/types";
import type { CustomerSurface } from "./customer-surfaces";

// A furniture workshop's customers, made up, for the browser tests: the real
// components, no database.

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const LEA = id(1);
const ADAM = id(2);
const MIA = id(3);
/** The moment the previews are looked at. */
const NOW = new Date("2026-12-23T09:00:00.000Z");

const TEAM: TeamView = {
  id: id(100),
  name: "Nordlicht Möbelwerkstatt GmbH",
  plan: "business",
  seats: 6,
  state: "active",
  members: 3,
  periodEnd: "2099-01-20T09:00:00.000Z",
  cancelAtPeriodEnd: false,
  subscriptionLive: true,
  me: { userId: LEA, role: "owner", seated: true },
};

const member = (
  userId: string,
  name: string,
  role: MemberView["role"],
): MemberView => ({
  userId,
  name,
  email: null,
  role,
  jobTitle: null,
  joinedAt: "2026-11-02T08:00:00.000Z",
  seated: true,
});

const MEMBERS = [
  member(LEA, "Lea Nordmann", "owner"),
  member(ADAM, "Adam Wegener", "admin"),
  member(MIA, "Mia Sommerfeld-Hagenbuch", "member"),
];
const ABSENCES: AbsenceView[] = [
  { userId: MIA, until: "2099-01-06", cover: "handover", coverId: LEA },
];
const PEOPLE = { me: LEA, members: MEMBERS, absences: ABSENCES };

const row = (
  n: number,
  name: string,
  rest: Partial<CustomerRow> = {},
): CustomerRow => ({
  id: id(300 + n),
  kind: "company",
  name,
  city: null,
  state: "customer",
  ownerId: LEA,
  contact: null,
  openDeals: 0,
  openCents: 0,
  ...rest,
});

const CUSTOMERS: CustomerRow[] = [
  row(1, "Architekturbüro Hansen & Partner", {
    city: "Lübeck",
    contact: "Birte Hansen",
    openDeals: 2,
    openCents: 1_845_050,
  }),
  row(2, "Café Fliederhof", {
    city: "Hamburg",
    state: "lead",
    ownerId: ADAM,
    contact: "Jonas Krug",
    openDeals: 1,
    openCents: 620_000,
  }),
  row(3, "Familie Petersen", {
    kind: "person",
    city: "Ahrensburg",
    openDeals: 1,
    openCents: 489_000,
  }),
  row(
    4,
    "Gemeinnützige Wohnungsbaugenossenschaft Norddeutsche Tiefebene eingetragene Genossenschaft mit beschränkter Haftung",
    {
      city: "Neumünster-Einfeld am Einfelder See",
      ownerId: MIA,
      contact: "Prof. Dr. Maximiliane von Hohenlohe-Langenscheidt",
      openDeals: 12,
      openCents: 128_450_075,
    },
  ),
  row(5, "Hotel Seeblick", {
    city: "Timmendorfer Strand",
    state: "former",
    ownerId: null,
  }),
  row(6, "Kita Regenbogen", { city: "Bargteheide", state: "lead" }),
  row(7, "Murat Yılmaz", { kind: "person", city: "Hamburg", ownerId: ADAM }),
  row(8, "Praxis Dr. Lindqvist", { contact: "Astrid Lindqvist" }),
];

const CUSTOMER: CustomerView = {
  id: id(301),
  kind: "company",
  name: "Architekturbüro Hansen & Partner",
  jobTitle: null,
  website: "https://hansen-partner.example/buero",
  email: "buero@hansen-partner.example",
  phone: "+49 451 555 01-0",
  city: "Lübeck",
  note: "Planen vor allem Praxen und kleine Büros.\nRechnungen immer mit Projektnummer.",
  state: "customer",
  ownerId: LEA,
  createdAt: "2026-11-04T09:12:00.000Z",
  entries: 3,
  tasks: 2,
  deletable: true,
};

const CONTACTS: ContactView[] = [
  {
    id: id(401),
    name: "Birte Hansen",
    jobTitle: "Inhaberin",
    email: "birte@hansen-partner.example",
    phone: "0151 555 0142",
    note: "Am besten vormittags anrufen.",
    entries: 2,
    deletable: true,
  },
  {
    id: id(402),
    name: "Ole Brodersen-Thiessen",
    jobTitle: "Projektleitung Innenausbau",
    email: "ole.brodersen-thiessen@hansen-partner.example",
    phone: null,
    note: "",
    entries: 0,
    deletable: false,
  },
];

const deal = (
  n: number,
  title: string,
  rest: Partial<DealView> = {},
): DealView => ({
  id: id(500 + n),
  customerId: id(301),
  customerName: "Architekturbüro Hansen & Partner",
  contactId: null,
  title,
  amountCents: null,
  phase: "new",
  phaseSince: "2026-12-10T10:00:00.000Z",
  lostReason: null,
  ownerId: LEA,
  expectedOn: null,
  deletable: true,
  ...rest,
});

const DEALS: DealView[] = [
  deal(1, "Empfang für die Praxis Lindenweg", {
    amountCents: 1_245_050,
    phase: "offer",
    contactId: id(401),
    expectedOn: "2027-01-15",
  }),
  deal(2, "Besprechungstisch", {
    amountCents: 600_000,
    phase: "talking",
    expectedOn: "2026-12-18",
    deletable: false,
  }),
  deal(3, "Teeküche im Erdgeschoss", {
    amountCents: 890_000,
    phase: "won",
    phaseSince: "2026-12-02T10:00:00.000Z",
  }),
  deal(4, "Regalwand Archiv", {
    amountCents: 310_000,
    phase: "lost",
    phaseSince: "2026-11-20T10:00:00.000Z",
    lostReason: "Sie haben günstiger gebraucht gekauft",
  }),
];

const ALL_DEALS: DealView[] = [
  deal(11, "Tresen und Barhocker", {
    customerId: id(302),
    customerName: "Café Fliederhof",
    amountCents: 620_000,
    ownerId: ADAM,
    expectedOn: "2027-02-01",
  }),
  deal(12, "Garderoben für drei Gruppen", {
    customerId: id(306),
    customerName: "Kita Regenbogen",
  }),
  deal(13, "Esstisch mit sechs Stühlen", {
    customerId: id(303),
    customerName: "Familie Petersen",
    phase: "talking",
    amountCents: 489_000,
    expectedOn: "2026-12-30",
  }),
  DEALS[1]!,
  deal(
    14,
    "Musterwohnungen: Einbauküchen, Garderoben und Badmöbel für 48 Wohneinheiten im Quartier am Einfelder See",
    {
      customerId: id(304),
      customerName: CUSTOMERS[3]!.name,
      phase: "offer",
      amountCents: 128_450_075,
      ownerId: MIA,
      expectedOn: "2027-03-31",
    },
  ),
  DEALS[0]!,
  DEALS[2]!,
  DEALS[3]!,
];

const totalsOf = (deals: DealView[]) =>
  Object.fromEntries(
    DEAL_PHASES.map((phase) => {
      const some = deals.filter((one) => one.phase === phase);
      return [
        phase,
        {
          count: some.length,
          cents: some.reduce((sum, one) => sum + (one.amountCents ?? 0), 0),
        },
      ];
    }),
  ) as PhaseTotals;

const named = (userId: string) => ({
  id: userId,
  name: MEMBERS.find((one) => one.userId === userId)?.name ?? null,
});
const NOBODY = { id: null, name: null };

const entry = (n: number, rest: Partial<HistoryEntry>): HistoryEntry => ({
  id: id(600 + n),
  position: String(n),
  kind: "note",
  actor: named(LEA),
  happenedOn: "2026-12-22",
  contact: NOBODY,
  deal: { id: null, title: null },
  from: NOBODY,
  to: NOBODY,
  fromValue: null,
  toValue: null,
  fields: [],
  body: null,
  fromAi: false,
  createdAt: "2026-12-22T14:20:00.000Z",
  ...rest,
});

const HISTORY: HistoryEntry[] = [
  entry(12, {
    kind: "call",
    contact: { id: id(401), name: "Birte Hansen" },
    happenedOn: "2026-12-23",
    createdAt: "2026-12-23T08:41:00.000Z",
    body: "Die Oberfläche soll matt sein, nicht seidenmatt. Sie schickt bis morgen die Maße der Nische.\n\nPreis ist in Ordnung.",
  }),
  entry(11, {
    kind: "deal_phase",
    actor: named(ADAM),
    deal: { id: id(501), title: "Empfang für die Praxis Lindenweg" },
    fromValue: "talking",
    toValue: "offer",
  }),
  entry(10, {
    body: "Zusammenfassung vom 21. Dezember\n\nOffen ist die Oberfläche des Empfangs. Als Nächstes: Muster schicken.",
    fromAi: true,
    happenedOn: "2026-12-21",
    createdAt: "2026-12-21T10:02:00.000Z",
  }),
  entry(9, {
    kind: "meeting",
    actor: { id: null, name: null },
    contact: { id: id(401), name: "Birte Hansen" },
    happenedOn: "2026-12-04",
    createdAt: "2026-12-05T07:30:00.000Z",
    body: "Aufmaß in der Praxis genommen.",
  }),
  entry(8, {
    kind: "contact_deleted",
    actor: named(ADAM),
    happenedOn: "2026-12-03",
    createdAt: "2026-12-03T12:00:00.000Z",
  }),
  entry(7, {
    kind: "deal_phase",
    deal: { id: id(504), title: "Regalwand Archiv" },
    fromValue: "offer",
    toValue: "lost",
    body: "Sie haben günstiger gebraucht gekauft",
    happenedOn: "2026-11-20",
    createdAt: "2026-11-20T10:00:00.000Z",
  }),
  entry(1, {
    kind: "created",
    actor: named(ADAM),
    to: named(LEA),
    happenedOn: "2026-11-04",
    createdAt: "2026-11-04T09:12:00.000Z",
  }),
];

const TASKS: TaskView[] = [
  {
    id: id(201),
    title: "Muster der matten Oberfläche schicken",
    state: "in_progress",
    priority: "high",
    dueOn: "2026-12-24",
    assigneeId: LEA,
    updatedAt: "2026-12-22T15:20:00.000Z",
    comments: 1,
    reported: false,
    customer: CUSTOMER.name,
  },
  {
    id: id(202),
    title: "Liefertermin für die Teeküche bestätigen",
    state: "open",
    priority: "normal",
    dueOn: null,
    assigneeId: MIA,
    updatedAt: "2026-12-21T15:20:00.000Z",
    comments: 0,
    reported: false,
    customer: CUSTOMER.name,
  },
];

const frame = (
  children: ReactNode,
  team: TeamView = TEAM,
  current: TeamPageId = "customers",
) => (
  <TeamFrame team={team} current={current}>
    {children}
  </TeamFrame>
);

const NONE = { lead: 0, customer: 0, former: 0 };

export function CustomerFixture({ surface }: { surface: CustomerSurface }) {
  switch (surface) {
    case "customers":
      return frame(
        <CustomerList
          team={PEOPLE}
          first={{
            customers: CUSTOMERS,
            next: { key: "praxis dr. lindqvist", id: id(308) },
          }}
          counts={{
            all: { lead: 12, customer: 1_240, former: 3 },
            mine: { lead: 4, customer: 18, former: 0 },
          }}
          view={{ mine: false, state: null }}
          mayWork
          manages
        />,
      );
    case "customers-empty":
      return frame(
        <CustomerList
          team={PEOPLE}
          first={{ customers: [], next: null }}
          counts={{ all: NONE, mine: NONE }}
          view={{ mine: false, state: null }}
          mayWork
          manages
        />,
      );
    case "customer-files":
      return frame(<CustomerFiles team={PEOPLE} mayWork />);
    case "customer-idle":
      return frame(
        <CustomerPage
          team={{
            ...TEAM,
            state: "payment_due",
            me: { userId: MIA, role: "member", seated: false },
          }}
          members={MEMBERS}
          absences={[]}
          customer={{ ...CUSTOMER, deletable: false }}
          contacts={CONTACTS.map((one) => ({ ...one, deletable: false }))}
          deals={DEALS.map((one) => ({ ...one, deletable: false }))}
          tasks={TASKS}
          history={{ entries: HISTORY, more: false }}
          now={NOW}
        />,
        {
          ...TEAM,
          state: "payment_due",
          me: { userId: MIA, role: "member", seated: false },
        },
      );
    case "customer":
      return frame(
        <CustomerPage
          team={TEAM}
          members={MEMBERS}
          absences={ABSENCES}
          customer={CUSTOMER}
          contacts={CONTACTS}
          deals={DEALS}
          tasks={TASKS}
          history={{ entries: HISTORY, more: true }}
          now={NOW}
        />,
      );
    case "customer-private":
      return frame(
        <CustomerPage
          team={TEAM}
          members={MEMBERS}
          absences={ABSENCES}
          customer={{
            ...CUSTOMER,
            id: id(307),
            kind: "person",
            name: "Murat Yılmaz",
            website: null,
            email: null,
            phone: null,
            city: null,
            note: "",
            state: "lead",
            ownerId: MIA,
            entries: 0,
            tasks: 0,
          }}
          contacts={[]}
          deals={[]}
          tasks={[]}
          history={{
            entries: [entry(1, { kind: "created", to: named(MIA) })],
            more: false,
          }}
          now={NOW}
        />,
      );
    case "customer-task":
      return frame(
        <TaskPage
          team={TEAM}
          members={MEMBERS}
          absences={ABSENCES}
          task={{
            id: id(201),
            title: "Muster der matten Oberfläche schicken",
            detail: "",
            state: "in_progress",
            priority: "high",
            dueOn: "2026-12-24",
            assigneeId: LEA,
            createdBy: LEA,
            createdAt: "2026-12-22T10:12:00.000Z",
            updatedAt: "2026-12-22T15:19:00.000Z",
            covering: false,
            about: {
              customerId: CUSTOMER.id,
              customerName: CUSTOMER.name,
              dealId: id(501),
              dealTitle: "Empfang für die Praxis Lindenweg",
            },
          }}
          deals={DEALS.slice(0, 2)}
          history={[
            {
              id: id(701),
              kind: "created",
              byAi: false,
              actor: named(LEA),
              from: NOBODY,
              to: named(LEA),
              fromState: null,
              toState: null,
              fields: [],
              body: null,
              createdAt: "2026-12-22T10:12:00.000Z",
            },
          ]}
          now={NOW}
        />,
        TEAM,
        "tasks",
      );
    case "deals":
      return frame(
        <DealBoard
          team={PEOPLE}
          deals={ALL_DEALS}
          totals={totalsOf(ALL_DEALS)}
          others={false}
          mine={false}
          mayWork
          now={NOW}
        />,
      );
    case "deals-empty":
      return frame(
        <DealBoard
          team={PEOPLE}
          deals={[]}
          totals={totalsOf([])}
          others={false}
          mine={false}
          mayWork
          now={NOW}
        />,
      );
  }
}
