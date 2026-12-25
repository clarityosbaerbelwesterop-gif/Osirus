import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Where the team plans are offered: on the pricing page and in the settings,
// each only once the switch says so, and how an invitation finds its way
// through sign-in.

const state = vi.hoisted(() => ({
  released: false,
  /** Who is signed in; null for a visitor. */
  user: null as { id: string } | null,
}));

vi.mock("../src/lib/billing/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/billing/config")>()),
  get TEAM_PLANS_PUBLIC() {
    return state.released;
  },
}));
vi.mock("../src/lib/gateway/owners", () => ({
  isOwnerUser: async (id: string) => id === "owner",
}));
vi.mock("../src/lib/product/session", () => ({
  loadAuthUser: async () => state.user,
  requireProductSession: async () => ({
    user: { ...state.user, name: "Nora Neu", email: "nora@firma.example" },
    identity: {},
  }),
  firstName: () => "Nora",
}));
vi.mock("../src/lib/agents/store", () => ({ listAgents: async () => [] }));
vi.mock("../src/lib/gateway/threads", () => ({
  isUuid: (value: unknown) => typeof value === "string",
  loadChatThread: async () => null,
}));
vi.mock("../src/components/agents-chat/agents-chat", () => ({
  AgentsChat: () => null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

const { default: PricingPage } = await import("../src/app/preise/page");
const { TeamPricingForOwners } =
  await import("../src/components/marketing/team-pricing");
const { ChosenPlan, PlanSection } =
  await import("../src/components/settings/plan-offer");
const { default: AppPage } = await import("../src/app/app/page");
const { default: InvitationPage } =
  await import("../src/app/einladung/[code]/page");
type CurrentPlanInfo =
  import("../src/components/settings/plan-offer").CurrentPlanInfo;

const CODE = "7K2M-9QXR-4TDB-HV3N";
const text = (node: ReactElement) =>
  renderToStaticMarkup(node)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

beforeEach(() => {
  state.released = false;
  state.user = null;
});

describe("the pricing page", () => {
  it("does not mention the team plans before the release", () => {
    const html = renderToStaticMarkup(createElement(PricingPage));

    expect(html).not.toMatch(/Business|Team wählen|je Platz|Platz und Monat/);
  });

  it("shows them to an owner account only, marked as unreleased", async () => {
    const shown = async (user: { id: string } | null) => {
      state.user = user;
      const node = await TeamPricingForOwners();
      return isValidElement(node) ? text(node) : null;
    };

    expect(await shown(null)).toBeNull();
    expect(await shown({ id: "somebody" })).toBeNull();
    expect(await shown({ id: "owner" })).toContain(
      "Nur du siehst diesen Abschnitt",
    );
  });

  it("shows both with their price per seat once released", () => {
    state.released = true;

    const html = renderToStaticMarkup(createElement(PricingPage));
    const words = text(createElement(PricingPage));

    expect(words).toContain("Team 30 € / Platz und Monat");
    expect(words).toContain("Business 60 € / Platz und Monat");
    expect(words).toContain("Ab 2 Plätzen, monatlich kündbar");
    expect(words).not.toContain("Nur du siehst diesen Abschnitt");
    const offers = JSON.parse(
      /<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)![1]!,
    ).offers as { name: string; price: number; eligibleQuantity?: unknown }[];
    expect(offers.map(({ name, price }) => [name, price])).toEqual([
      ["Pro", 20],
      ["Developer", 50],
      ["Ultra 100", 100],
      ["Ultra 200", 200],
      ["Team (je Platz)", 30],
      ["Business (je Platz)", 60],
    ]);
    expect(offers.map((offer) => Boolean(offer.eligibleQuantity))).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
    ]);
  });
});

describe("the plan in the settings", () => {
  const plan = (patch: Partial<CurrentPlanInfo>) =>
    text(
      createElement(PlanSection, {
        current: {
          label: "Free",
          status: null,
          periodEnd: null,
          cancelAtPeriodEnd: false,
          trialEligible: true,
          canManage: false,
          ...patch,
        },
      }),
    );
  const seat = { teamName: "Nordlicht", plan: "team" as const, lead: false };

  it("names the team plans only to people who are offered them", () => {
    expect(plan({})).not.toMatch(/Business|je Platz/);
    expect(plan({ teamPlansOffered: true })).toContain(
      "Für Firmen: Team 30 €, Business 60 € je Platz und Monat, ab 2 Plätzen.",
    );
  });

  it("says where a member's plan comes from, without dates or a second offer up front", () => {
    const shown = plan({
      label: "Team",
      // An own plan that ended long ago must not lend its date to the seat.
      status: "canceled",
      periodEnd: "2026-02-01T10:00:00.000Z",
      trialEligible: false,
      seat,
      teamPlansOffered: true,
    });

    expect(shown).toContain(
      "Aus deinem Platz im Team „Nordlicht“. Bezahlt wird er vom Team.",
    );
    expect(shown).toContain("Zusätzlich einen eigenen Plan buchen");
    expect(shown).not.toContain("1. Februar 2026");
    expect(shown).not.toContain("Für Firmen");
  });

  it("tells the lead it is the team's plan, and a bigger own plan that it counts", () => {
    expect(
      plan({
        label: "Team",
        status: "active",
        periodEnd: "2027-01-20T10:00:00.000Z",
        canManage: true,
        seat: { ...seat, lead: true },
      }),
    ).toMatch(
      /Verlängert sich am 20\. Januar 2027\..*Der Plan deines Teams „Nordlicht“/,
    );
    expect(plan({ label: "Ultra 100", status: "active", seat })).toContain(
      "Für dich gilt der größere Plan, das ist dein eigener.",
    );
  });
});

describe("the plan a person chose before signing in", () => {
  const chosen = (patch: Partial<CurrentPlanInfo>, id: "pro" | "developer") =>
    text(
      createElement(ChosenPlan, {
        id,
        current: {
          label: "Free",
          status: null,
          periodEnd: null,
          cancelAtPeriodEnd: false,
          trialEligible: true,
          canManage: false,
          ...patch,
        },
      }),
    );

  it("is one click from the payment, with its price and the free week", () => {
    expect(chosen({}, "pro")).toMatch(
      /Dein gewählter Plan: Pro .*7 Tage sind kostenlos, danach 20 € im Monat.*Weiter zur Zahlung/,
    );
    // The free week is Pro's, and only for a first subscription.
    expect(chosen({}, "developer")).not.toContain("kostenlos");
    expect(chosen({ trialEligible: false }, "pro")).not.toContain("kostenlos");
  });

  it("never starts a second subscription next to a running one", () => {
    const shown = chosen({ label: "Pro", status: "active" }, "developer");

    expect(shown).toContain("wechselst du im Kundenportal");
    expect(shown).not.toContain("Weiter zur Zahlung");
    expect(chosen({ label: "Pro", status: "trialing" }, "pro")).toBe("");
  });
});

describe("an invitation opened before signing in", () => {
  const open = (params: Record<string, string> = {}) =>
    AppPage({ searchParams: Promise.resolve(params) } as never);
  const landing = async (code: string) =>
    text(await InvitationPage({ params: Promise.resolve({ code }) }));

  it("travels through sign-in and is shown right after it", async () => {
    const page = await InvitationPage({
      params: Promise.resolve({ code: CODE }),
    });
    const html = renderToStaticMarkup(page);

    expect(html).toContain(`href="/auth/sign-in?einladung=${CODE}"`);
    expect(html).toContain(`href="/auth/sign-up?einladung=${CODE}"`);
    await expect(open({ einladung: CODE })).rejects.toThrow(
      `redirect:/app/team?code=${CODE}`,
    );
  });

  it("never interrupts a visit without one, or a link into a chat", async () => {
    await expect(open()).resolves.toBeTruthy();
    await expect(open({ session: "a-chat" })).resolves.toBeTruthy();
    await expect(open({ prompt: "Hallo" })).resolves.toBeTruthy();
  });

  it("goes the same way as a plan chosen on the pricing page", async () => {
    await expect(open({ plan: "pro" })).rejects.toThrow(
      "redirect:/app/settings?plan=pro",
    );
    await expect(open({ plan: "business" })).rejects.toThrow(
      "redirect:/app/team?plan=business",
    );
  });

  it("leads a signed-in person straight to it, and names no team to others", async () => {
    expect(await landing(CODE)).toContain("Du bist in ein Team eingeladen");
    expect(await landing(CODE)).toContain("Konto erstellen");
    expect(await landing("7K2M-9QX")).toContain(
      "Dieser Link ist nicht vollständig.",
    );

    state.user = { id: "somebody" };
    await expect(landing(CODE)).rejects.toThrow(
      `redirect:/app/team?code=${CODE}`,
    );
  });
});
