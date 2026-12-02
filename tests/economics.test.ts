import { beforeEach, describe, expect, it, vi } from "vitest";

// Owner's decision 2026-12-02: customers pay Osirus, 60 % of the net
// revenue may go to the models (as OpenRouter credit), 40 % stays. The
// owners hear once a day, in the inbox and by e-mail, before the credit
// runs out.

const state = vi.hoisted(() => ({
  credit: null as null | {
    remainingUsd: number;
    totalUsd: number;
    usedUsd: number;
    checkedAt: number;
  },
  spentWeek: 0,
  subscriptions: [] as Array<{ plan: string; count: number }>,
  owners: [] as Array<{
    user_id: string;
    organization_id: string;
    workspace_id: string;
  }>,
  created: true,
  notified: [] as Array<{ userId: string; kind: string; dedupeKey: string }>,
  mails: [] as Array<{ to: string[]; subject: string; text: string }>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({
  queryAs: async () => [],
  querySystem: async (sql: string) => {
    if (sql.includes("billing_subscriptions")) return state.subscriptions;
    if (sql.includes("verified_owner_ids")) return state.owners;
    if (sql.includes("as spent")) return [{ spent: state.spentWeek }];
    return [];
  },
}));
vi.mock("@/lib/gateway/provider-credit", async (load) => ({
  ...(await load<typeof import("@/lib/gateway/provider-credit")>()),
  openRouterCredit: async () => state.credit,
}));
vi.mock("@/lib/product/notifications", () => ({
  notify: async (
    recipient: { userId: string },
    input: { kind: string; dedupeKey: string },
  ) => {
    state.notified.push({
      userId: recipient.userId,
      kind: input.kind,
      dedupeKey: input.dedupeKey,
    });
    return state.created;
  },
}));
vi.mock("@/lib/mail/send", () => ({
  sendMail: async (message: {
    to: string[];
    subject: string;
    text: string;
  }) => {
    state.mails.push(message);
    return { sent: true, id: "m1" };
  },
}));

const {
  checkProviderCredit,
  creditWarning,
  economicsOverview,
  moneyFlow,
  topUpAdvice,
} = await import("@/lib/billing/economics");

const NOW = new Date("2026-12-02T08:00:00Z");

beforeEach(() => {
  state.credit = null;
  state.spentWeek = 0;
  state.subscriptions = [];
  state.owners = [
    { user_id: "u-owner", organization_id: "o1", workspace_id: "w1" },
  ];
  state.created = true;
  state.notified = [];
  state.mails = [];
  process.env.OSIRUS_OWNER_EMAILS = "owner@example.com";
});

describe("the money flow", () => {
  it("gives the models 60 % of net revenue and keeps 40 %", () => {
    const flow = moneyFlow({
      pro: 1,
      developer: 0,
      ultra_100: 0,
      ultra_200: 0,
    });
    // 20 € − (1.5 % + 0.25 €) = 19.45 € net
    expect(flow).toMatchObject({
      revenueEur: 20,
      netEur: 19.45,
      modelBudgetEur: 11.67,
      marginEur: 7.78,
    });
    expect(flow.modelBudgetUsd).toBeCloseTo(11.67 * 1.1253, 2);
  });

  it("suggests an automatic top-up of a week's budget below a week's spend", () => {
    // 129 $ a month is 29.77 $ a week: 30 $ in whole 5-$ steps.
    expect(topUpAdvice(12.3, 129)).toEqual({ belowUsd: 15, amountUsd: 30 });
    expect(topUpAdvice(0, 0)).toEqual({ belowUsd: 5, amountUsd: 10 });
  });

  it("adds up the plans people pay for now", async () => {
    state.subscriptions = [
      { plan: "pro", count: 3 },
      { plan: "ultra_100", count: 1 },
    ];
    state.credit = {
      remainingUsd: 40,
      totalUsd: 50,
      usedUsd: 10,
      checkedAt: 0,
    };
    state.spentWeek = 7;
    const overview = await economicsOverview();
    expect(overview.revenueEur).toBe(160);
    expect(overview.daysLeft).toBe(40);
    expect(overview.plans.find((plan) => plan.plan === "pro")?.count).toBe(3);
  });
});

describe("the low-credit warning", () => {
  it("names the days left, or that the top models are off", () => {
    const topUp = { belowUsd: 10, amountUsd: 25 };
    expect(
      creditWarning({ remainingUsd: 6, spentWeekUsd: 14, daysLeft: 3, topUp })
        .title,
    ).toBe("OpenRouter-Guthaben reicht noch etwa 3 Tage");
    const empty = creditWarning({
      remainingUsd: 0.2,
      spentWeekUsd: 14,
      daysLeft: 0.1,
      topUp,
    });
    expect(empty.title).toContain("aufgebraucht");
    expect(empty.body).toContain("automatische Aufladung");
  });

  it("tells the owners once a day, in the inbox and by e-mail", async () => {
    state.credit = { remainingUsd: 6, totalUsd: 50, usedUsd: 44, checkedAt: 0 };
    state.spentWeek = 14; // two a day: three days left
    const first = await checkProviderCredit(NOW);
    expect(first).toMatchObject({
      checked: true,
      low: true,
      notified: 1,
      mailed: true,
    });
    expect(state.notified[0]).toEqual({
      userId: "u-owner",
      kind: "provider_credit_low",
      dedupeKey: "provider-credit-low:2026-12-02",
    });
    expect(state.mails[0].to).toEqual(["owner@example.com"]);
    // Later the same day: the inbox entry exists already, no second e-mail.
    state.created = false;
    const again = await checkProviderCredit(NOW);
    expect(again).toMatchObject({ low: true, notified: 0, mailed: false });
    expect(state.mails).toHaveLength(1);
  });

  it("stays quiet while the credit lasts a week or more", async () => {
    state.credit = {
      remainingUsd: 30,
      totalUsd: 50,
      usedUsd: 20,
      checkedAt: 0,
    };
    state.spentWeek = 14; // fifteen days
    expect(await checkProviderCredit(NOW)).toMatchObject({
      checked: true,
      low: false,
      notified: 0,
    });
    expect(state.notified).toHaveLength(0);
  });

  it("does nothing when the balance cannot be read", async () => {
    expect(await checkProviderCredit(NOW)).toMatchObject({ checked: false });
    expect(state.notified).toHaveLength(0);
  });
});
