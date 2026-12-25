import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// What the team's screens say, rendered from the same made-up team as the
// browser previews.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push() {}, replace() {}, refresh() {} }),
  usePathname: () => "/app/team",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../src/components/shell/page-frame", () => ({
  PageFrame: (props: { title: string; lede?: string; children: ReactNode }) =>
    createElement(
      "main",
      null,
      createElement("h1", null, props.title),
      createElement("p", null, props.lede),
      props.children,
    ),
}));

const { TeamFixture } = await import("../src/app/ui-fixtures/team-fixtures");
const { TeamFrame } = await import("../src/components/team/team-frame");
const { TeamPlanView } = await import("../src/components/team/team-plan");
const { TeamStart } = await import("../src/components/team/team-start");
const { AcceptInvitation } =
  await import("../src/components/team/accept-invitation");
const { MemberList } = await import("../src/components/team/member-list");
const { boardView, TaskBoard } =
  await import("../src/components/team/task-board");
const { TaskPage } = await import("../src/components/team/task-page");
const { AwayStatus } = await import("../src/components/team/away-status");
const { ReportText } = await import("../src/components/team/report-text");
type TeamView = import("../src/lib/teams/types").TeamView;
type MemberView = import("../src/lib/teams/types").MemberView;
type TaskDetail = import("../src/lib/teams/task-types").TaskDetail;
type TaskEvent = import("../src/lib/teams/task-types").TaskEvent;
type CoveredTask = import("../src/lib/teams/task-types").CoveredTask;

const render = (node: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(node)
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
const surface = (name: Parameters<typeof TeamFixture>[0]["surface"]) =>
  render(createElement(TeamFixture, { surface: name }));

const team = (patch: Partial<TeamView> = {}): TeamView => ({
  id: "t",
  name: "Nordlicht",
  plan: "team",
  seats: 3,
  state: "active",
  members: 2,
  periodEnd: "2027-01-20T09:00:00.000Z",
  cancelAtPeriodEnd: false,
  subscriptionLive: true,
  me: { userId: "me", role: "owner", seated: true },
  ...patch,
});

const member = (
  userId: string,
  patch: Partial<MemberView> = {},
): MemberView => ({
  userId,
  name: userId,
  email: null,
  role: "member",
  jobTitle: null,
  joinedAt: "2026-12-01T08:00:00.000Z",
  seated: true,
  ...patch,
});

const plan = (
  view: TeamView,
  patch: Partial<Parameters<typeof TeamPlanView>[0]> = {},
) =>
  render(
    createElement(TeamPlanView, {
      team: view,
      leadName: "Lea",
      offered: true,
      canPay: true,
      canOpenPortal: true,
      ownPlan: null,
      changed: false,
      points: { team: [], business: [] },
      ...patch,
    }),
  );

describe("before a person is in a team", () => {
  it("offers to start one at the prices of the seats, or to join", () => {
    const text = surface("team-start");

    expect(text).toContain(
      "Team kostet 30 €, Business 60 € je Platz und Monat, ab 2 Plätzen",
    );
    expect(text).toContain("Name des Teams");
    expect(text).toContain("Einladungslink oder Code");
  });

  it("says plainly when the plans cannot be booked, joining stays", () => {
    const text = render(createElement(TeamStart, { offered: false }));

    expect(text).toContain("Team und Business sind gerade nicht buchbar.");
    expect(text).not.toContain("30 €");
    expect(text).not.toContain("Name des Teams");
    expect(text).toContain("Einladung ansehen");
  });

  it("shows an invitation with the choice, and why a dead one is dead", () => {
    const text = surface("team-invitation");
    expect(text).toContain("Lea Nordmann lädt dich ein.");
    expect(text).toContain("Du kommst als „Mitglied“ dazu.");
    expect(text).toContain("Nicht beitreten");

    const dead = render(
      createElement(AcceptInvitation, {
        code: "x",
        preview: {
          outcome: "expired",
          teamName: "Nordlicht",
          role: "member",
          invitedBy: "Lea",
        },
      }),
    );
    expect(dead).toContain("Diese Einladung ist abgelaufen.");
    expect(dead).not.toContain("Beitreten");
  });
});

describe("the members", () => {
  it("can be edited by the lead, and by a member only in their own row", () => {
    const lead = surface("team-members");
    expect(lead).toContain("Mitglied einladen");
    expect(lead).toContain("nora@nordlicht.example");
    expect(lead.match(/Bearbeiten/g)).toHaveLength(4);

    const own = render(
      createElement(MemberList, {
        team: team({ me: { userId: "me", role: "member", seated: true } }),
        members: [member("me"), member("other", { seated: false })],
        absences: [],
      }),
    );
    expect(own.match(/Bearbeiten/g)).toHaveLength(1);
    expect(own).toContain("me (du)");
    expect(own).toContain("Ohne Platz");
  });

  it("are shown as away, to be changed only by the person themselves", () => {
    const list = (me: string) =>
      render(
        createElement(MemberList, {
          team: team({ me: { userId: me, role: "admin", seated: true } }),
          members: [member("me"), member("other")],
          absences: [
            {
              userId: "me",
              until: "2099-01-06",
              cover: "handover",
              coverId: "other",
            },
          ],
        }),
      );

    const mine = list("me");
    expect(mine).toContain("Abwesend bis 6. Januar 2099");
    expect(mine).toContain("other übernimmt sie");
    expect(mine).toContain("Ich bin wieder da");
    expect(mine).toContain("Abwesenheit ändern");

    const theirs = list("other");
    expect(theirs).toContain("Abwesend bis 6. Januar 2099");
    expect(theirs).not.toContain("Ich bin wieder da");
    expect(theirs.match(/Abwesend melden/g)).toHaveLength(1);
  });
});

describe("the tasks of a team", () => {
  const board = (
    patch: Partial<Parameters<typeof TaskBoard>[0]> = {},
    html = false,
  ) => {
    const node = createElement(TaskBoard, {
      team: team(),
      members: [member("me"), member("other")],
      absences: [],
      tasks: [],
      counts: { mine: 0, all: 0 },
      view: { all: false, done: false },
      ...patch,
    });
    return html ? renderToStaticMarkup(node) : render(node);
  };

  it("stand by state, with what presses and whose they are", () => {
    const page = surface("team-tasks");

    expect(page).toMatch(/In Arbeit 2 .* Offen 4 .* Blockiert 1 /);
    expect(page).toContain("Dringend");
    expect(page).toContain("Überfällig seit 21. Dezember");
    expect(page).toContain("Heute fällig");
    expect(page).toContain("Morgen fällig");
    expect(page).toContain("KI-Bericht");
    expect(page).toContain("3 Kommentare");
    expect(page).toContain("Mia Sommerfeld-Hagenbuch · abwesend");
    expect(page).toContain("Noch niemand");
  });

  it("can be read but not worked on without a seat", () => {
    const tasks = [
      {
        id: "t1",
        title: "Angebot schreiben",
        state: "open" as const,
        priority: "normal" as const,
        dueOn: null,
        assigneeId: "me",
        updatedAt: "2026-12-22T15:20:00.000Z",
        comments: 0,
        reported: false,
      },
    ];

    const seated = board({ tasks }, true);
    const idle = board(
      {
        tasks,
        team: team({ me: { userId: "me", role: "member", seated: false } }),
      },
      true,
    );

    expect(seated).toContain("Neue Aufgabe");
    expect(seated).toContain("„Angebot schreiben“ als erledigt markieren");
    expect(idle).toContain('href="/app/team/tasks/t1"');
    expect(idle).not.toContain("<button");
  });

  it("are empty in the words of the view, with a way to the others", () => {
    expect(board()).toContain(
      "Du hast keine offenen Aufgaben Leg eine an: was zu tun ist",
    );
    expect(board({ counts: { mine: 0, all: 3 } })).toContain(
      "Im Team gibt es noch welche. Alle Aufgaben ansehen",
    );
    expect(board({ view: { all: true, done: false } })).toContain(
      "Keine offenen Aufgaben",
    );
    expect(board({ view: { all: false, done: true } })).toContain(
      "Noch nichts erledigt",
    );
  });

  it("follow the address, and anything unknown is one's own to do", () => {
    expect(boardView({ wer: "alle", stand: "erledigt" })).toEqual({
      all: true,
      done: true,
    });
    expect(boardView({})).toEqual({ all: false, done: false });
    expect(boardView({ wer: "bogus", stand: ["erledigt", "x"] })).toEqual({
      all: false,
      done: false,
    });
  });
});

describe("one task", () => {
  const detail: TaskDetail = {
    id: "t1",
    title: "Angebot schreiben",
    detail: "",
    state: "open",
    priority: "normal",
    dueOn: null,
    assigneeId: "other",
    createdBy: "other",
    createdAt: "2026-12-18T10:12:00.000Z",
    updatedAt: "2026-12-18T10:12:00.000Z",
    covering: false,
    message: null,
  };
  const entry = (patch: Partial<TaskEvent>): TaskEvent => ({
    id: "e",
    kind: "comment",
    byAi: false,
    actor: { id: "other", name: "other" },
    from: { id: null, name: null },
    to: { id: null, name: null },
    fromState: null,
    toState: null,
    fields: [],
    body: null,
    createdAt: "2026-12-18T10:12:00.000Z",
    ...patch,
  });
  const page = (patch: Partial<Parameters<typeof TaskPage>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(TaskPage, {
        team: team({ me: { userId: "me", role: "member", seated: true } }),
        members: [member("me"), member("other")],
        absences: [],
        task: detail,
        history: [],
        ...patch,
      }),
    );

  it("tells who did what in order, and what the AI wrote says so", () => {
    const text = surface("team-task");
    const steps = [
      "Adam Wegener hat die Aufgabe angelegt und Mia Sommerfeld-Hagenbuch gegeben",
      "Frau Petersen war heute in der Werkstatt.",
      "Mia Sommerfeld-Hagenbuch hat den Status auf „In Arbeit“ gesetzt",
      "KI-Bericht",
      "Von der KI geschrieben, in Vertretung für Mia Sommerfeld-Hagenbuch. Verschickt oder zugesagt hat sie nichts.",
      "Aus der Aufgabe und den Kommentaren ergibt sich ein Angebot",
      "Die KI für Mia Sommerfeld-Hagenbuch hat die Aufgabe Lea Nordmann übergeben",
      "Danke, ich übernehme das heute.",
    ];
    const places = steps.map((step) => text.indexOf(step));

    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it("shows what people typed as they typed it, never as markup", () => {
    const html = page({
      history: [entry({ body: "**fett**\n<b onclick='x()'>da</b>" })],
    });

    expect(html).toContain("**fett**\n&lt;b onclick=");
    expect(html).not.toContain("<b ");
  });

  it("leads back to the message it was made from", () => {
    const message = { id: "m1", channelId: "c1", channelName: "Einkauf" };

    expect(page({ task: { ...detail, message } })).toContain(
      '<a href="/app/team/channels/c1?nachricht=m1">Nachricht in „Einkauf“</a>',
    );
    expect(page()).not.toContain("Anlass");
  });

  it("says that the AI is at work while it stands in", () => {
    expect(page({ task: { ...detail, covering: true } })).toContain(
      "Die KI vertritt other und arbeitet an dieser Aufgabe.",
    );
    expect(page()).not.toContain("Die KI vertritt");
  });

  it("is only read by somebody without a seat", () => {
    const html = page({
      team: team({ me: { userId: "me", role: "member", seated: false } }),
    });

    expect(html).toContain("Angebot schreiben");
    expect(html.match(/<select[^>]*disabled/g)).toHaveLength(3);
    expect(html).not.toContain("<textarea");
    expect(html).not.toContain("Bearbeiten");
  });

  it("can be deleted by whoever created it and by admins, nobody else", () => {
    expect(page()).not.toContain("Aufgabe löschen");
    expect(page({ task: { ...detail, createdBy: "me" } })).toContain(
      "Aufgabe löschen",
    );
    expect(page({ team: team() })).toContain("Aufgabe löschen");
  });
});

describe("a report of the AI", () => {
  it("loads nothing, runs nothing and leads out only by a click", () => {
    const html = renderToStaticMarkup(
      createElement(ReportText, {
        text: [
          "# Vorbereitet",
          "![Plan](https://fremd.example/pixel.png)",
          "<img src=x onerror=alert(1)><script>alert(1)</script>",
          "[klick](javascript:alert(1)) und [Quelle](https://quelle.example/a)",
        ].join("\n\n"),
      }),
    );

    expect(html).toContain("<h4>Vorbereitet</h4>");
    expect(html).not.toMatch(/<img|<script|javascript:/);
    expect(html).toContain(
      '<a href="https://fremd.example/pixel.png" target="_blank" rel="noopener noreferrer nofollow">Bild: Plan</a>',
    );
    expect(html).toContain(
      '<a href="https://quelle.example/a" target="_blank"',
    );
  });
});

describe("away and back", () => {
  const covered = (n: number, patch: Partial<CoveredTask> = {}) => ({
    taskId: `t${n}`,
    title: `Aufgabe ${n}`,
    state: "open" as const,
    outcome: "reported" as const,
    colleagueId: null,
    ...patch,
  });
  const status = (patch: Partial<Parameters<typeof AwayStatus>[0]>) =>
    render(
      createElement(AwayStatus, {
        members: [member("me"), member("other")],
        absence: undefined,
        covered: [],
        now: new Date("2026-12-23T09:00:00.000Z"),
        ...patch,
      }),
    );

  it("a returning member reads what became of each task", () => {
    const text = status({
      covered: [
        covered(1),
        covered(2, { outcome: "handed_over", colleagueId: "other" }),
        covered(3, { outcome: "refused" }),
        covered(4, { outcome: "failed" }),
      ],
    });

    expect(text).toContain("Während du weg warst");
    expect(text).toContain("Gelesen");
    expect(text).toContain("Aufgabe 1 : Bericht der KI liegt bereit");
    expect(text).toContain("Aufgabe 2 : ging an other");
    expect(text).toContain(
      "Aufgabe 3 : nicht bearbeitet, dein Kontingent war aufgebraucht",
    );
    expect(text).toContain(
      "Aufgabe 4 : nicht bearbeitet, ein Bericht kam nicht zustande",
    );
  });

  it("while still away the page says until when, and how to end it", () => {
    const text = status({
      absence: {
        userId: "me",
        until: "2026-12-30",
        cover: "report",
        coverId: null,
      },
      covered: [covered(1)],
    });

    expect(text).toContain("Du bist bis 30. Dezember abwesend");
    expect(text).toContain("hinterlässt auf jeder einen Bericht");
    expect(text).toContain("Ich bin wieder da");
    expect(text).toContain("Aufgabe 1");
    expect(text).not.toContain("Gelesen");
  });

  it("a long list is folded, and without anything to say there is nothing", () => {
    const text = status({
      covered: Array.from({ length: 9 }, (_, n) => covered(n + 1)),
    });

    expect(text).toContain("Noch 3 Aufgaben");
    expect(text).toContain("Aufgabe 9");
    expect(status({})).toBe("");
  });
});

describe("the plan of a team", () => {
  it("shows seats, amount and the next date, with the way to Stripe", () => {
    const text = plan(team());

    expect(text).toContain("Team · 3 Plätze · 90 € im Monat");
    expect(text).toContain(
      "2 von 3 Plätzen belegt · verlängert sich am 20. Januar 2027",
    );
    expect(text).toContain("Abo und Rechnungen verwalten");
    expect(text).toContain("Änderung bei Stripe bestätigen");
    expect(text).toContain("3 Plätze × 30 € = 90 € im Monat");
    expect(text).toContain(
      "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.",
    );
    expect(plan(team({ cancelAtPeriodEnd: true }))).toContain(
      "gekündigt, läuft bis 20. Januar 2027",
    );
  });

  it("starts a first booking at two seats, or at one per member", () => {
    const fresh = {
      plan: null,
      seats: 0,
      state: "new" as const,
      subscriptionLive: false,
    };
    const first = plan(team({ ...fresh, members: 1 }));
    expect(first).toContain("Noch keine Plätze gebucht.");
    expect(first).toContain("2 Plätze × 30 € = 60 € im Monat");
    expect(first).toContain("Weiter zur Zahlung");
    expect(first).toContain("Team auflösen");

    expect(plan(team({ ...fresh, members: 5 }))).toContain(
      "5 Plätze × 30 € = 150 € im Monat",
    );
  });

  it("offers a member no booking, and says where theirs comes from", () => {
    const text = plan(
      team({ me: { userId: "me", role: "member", seated: true } }),
      { ownPlan: "Pro" },
    );

    expect(text).toContain("Das Team leitet Lea");
    expect(text).toContain(
      "Dein eigener Plan Pro läuft neben dem Team weiter.",
    );
    expect(text).not.toContain("Stripe bestätigen");
    expect(text).not.toContain("Umbenennen");
    expect(text).not.toContain("auflösen");
  });

  it("does not let anyone book while the plans are not offered", () => {
    const text = plan(
      team({ plan: null, seats: 0, state: "new", subscriptionLive: false }),
      { offered: false },
    );
    expect(text).toContain("Team und Business sind gerade nicht buchbar.");
    expect(text).not.toContain("Weiter zur Zahlung");
  });
});

describe("a team that cannot work right now", () => {
  it("tells the lead what to do and the others that they can still read", () => {
    const notice = (view: TeamView) =>
      render(TeamFrame({ team: view, current: "members", children: "Inhalt" }));
    const member = { userId: "me", role: "member" as const, seated: false };

    for (const [state, lead, others] of [
      ["payment_due", /Prüfe deine Zahlungsart/, /die Leitung kann das klären/],
      ["too_few_seats", /weniger als 2 Plätze/, /zu wenige Plätze gebucht/],
      ["ended", /mit neu gebuchten Plätzen/, /Alles bleibt lesbar\./],
    ] as const) {
      expect(notice(team({ state }))).toMatch(lead);
      expect(notice(team({ state }))).toContain("Zum Plan");
      expect(notice(team({ state, me: member }))).toMatch(others);
      expect(notice(team({ state, me: member }))).not.toContain("Zum Plan");
    }
    expect(notice(team({ me: member }))).toContain(
      "Für dich ist gerade kein Platz gebucht.",
    );
    expect(notice(team())).not.toMatch(/ruht|gebucht\./);
  });
});
