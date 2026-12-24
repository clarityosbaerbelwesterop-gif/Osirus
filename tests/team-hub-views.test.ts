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
type TeamView = import("../src/lib/teams/types").TeamView;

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

  it("says plainly that the plans cannot be booked yet, joining stays", () => {
    const text = render(createElement(TeamStart, { offered: false }));

    expect(text).toContain("Team und Business sind noch nicht buchbar.");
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

    const members = ["me", "other"].map((userId) => ({
      userId,
      name: userId,
      email: null,
      role: "member" as const,
      jobTitle: null,
      joinedAt: "2026-12-01T08:00:00.000Z",
      seated: userId === "me",
    }));
    const member = render(
      createElement(MemberList, {
        team: team({ me: { userId: "me", role: "member", seated: true } }),
        members,
      }),
    );
    expect(member.match(/Bearbeiten/g)).toHaveLength(1);
    expect(member).toContain("me (du)");
    expect(member).toContain("Ohne Platz");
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

  it("does not let anyone book before the release", () => {
    const text = plan(
      team({ plan: null, seats: 0, state: "new", subscriptionLive: false }),
      { offered: false },
    );
    expect(text).toContain("Team und Business sind noch nicht buchbar.");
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
