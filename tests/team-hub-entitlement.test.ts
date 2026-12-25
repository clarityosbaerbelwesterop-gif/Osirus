import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import {
  addMember,
  seedPerson,
  startTeam,
  storeSubscription,
} from "./helpers/team-hub";

// A member of a paid team is entitled like a person who pays for that plan,
// at every place that asks: the models, the budgets, own keys, Code, routines
// and the cloud computer. All of them ask one of the two functions here.

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));

vi.mock("server-only", () => ({}));
vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));

const { quotaStatusFor } = await import("../src/lib/billing/enforce");
const { hasPaidAccess } = await import("../src/lib/billing/paid-access");
const { currentSubscription } = await import("../src/lib/billing/store");
const { activeSeats, activeSubscriptions, moneyFlow } =
  await import("../src/lib/billing/economics");
const { modelAccessForUser } = await import("../src/lib/gateway/access");
const { routineAllowance } = await import("../src/lib/agents/routine-store");
const { teamSeatOf } = await import("../src/lib/teams/seat");
const { BILLING_CONFIG } = await import("../src/lib/billing/config");

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(() => {
  vi.stubEnv("OSIRUS_FREE_TIER_ENABLED", "true");
});

async function paidTeam(label: string, plan = "business", seats = 3) {
  const lead = await seedPerson(db, `Lea${label}`);
  const member = await seedPerson(db, `Mia${label}`);
  const teamId = await startTeam(db, lead);
  const subscription = await storeSubscription(db, lead.userId, {
    plan,
    seats,
  });
  await addMember(db, lead, teamId, member);
  return { lead, member, teamId, subscription };
}

const plan = async (person: TestIdentity) =>
  (await quotaStatusFor(person.userId)).plan;

describe("a seat in a paid team", () => {
  it("gives the lead and every member the team's plan and its budgets", async () => {
    const { lead, member } = await paidTeam("Budget");

    for (const person of [lead, member]) {
      const quota = await quotaStatusFor(person.userId);
      expect(quota).toMatchObject({ plan: "business", allowed: true });
      expect(quota.windows.map((window) => window.budgetUsd).sort()).toEqual(
        [
          BILLING_CONFIG.plans.business.fiveHourBudgetUsd,
          BILLING_CONFIG.plans.business.weeklyBudgetUsd,
        ].sort(),
      );
    }
  });

  it("opens what paid plans open: every model, own keys, routines, the computer", async () => {
    const { member } = await paidTeam("Open", "team");

    const access = await modelAccessForUser(member.userId);

    // freeOnly false is what the model lists, own keys and Code ask for.
    expect(access).toMatchObject({ unlimited: false, freeOnly: false });
    expect(await hasPaidAccess(member.userId)).toBe(true);
    expect(await routineAllowance(member)).toMatchObject({
      routines: 10,
      hourly: true,
    });
  });

  it("counts each person's use against their own budget, not the team's", async () => {
    const { lead, member } = await paidTeam("Own");
    await db.raw(
      `insert into osirus.model_calls
         (organization_id, workspace_id, provider, model, logical_role, status,
          estimated_cost_usd, request_metadata, completed_at)
       values ($1, $2, 'test', 'test:model', 'CHAT', 'completed', 9.5,
               jsonb_build_object('userId', $3::text), now())`,
      [member.organizationId, member.workspaceId, member.userId],
    );

    expect(await quotaStatusFor(member.userId)).toMatchObject({
      allowed: false,
      reason: "quota_exhausted",
    });
    expect(await quotaStatusFor(lead.userId)).toMatchObject({ allowed: true });
  });

  it("ends with the payment, the subscription, the membership or the seat", async () => {
    const { lead, member, teamId, subscription } = await paidTeam("Ends");
    expect(await plan(member)).toBe("business");

    for (const status of ["past_due", "unpaid", "canceled"]) {
      await storeSubscription(db, lead.userId, {
        id: subscription,
        plan: "business",
        seats: 3,
        status,
      });
      expect(await plan(member), status).toBe("free");
      expect(await hasPaidAccess(member.userId), status).toBe(false);
      // Paying for a team that is closed gives the lead nothing either.
      expect(await plan(lead), status).toBe("free");
      expect(await hasPaidAccess(lead.userId), status).toBe(false);
    }

    await storeSubscription(db, lead.userId, {
      id: subscription,
      plan: "business",
      seats: 3,
    });
    expect(await plan(member)).toBe("business");
    // One seat is not a team.
    await storeSubscription(db, lead.userId, {
      id: subscription,
      plan: "business",
      seats: 1,
    });
    expect(await plan(lead)).toBe("free");
    expect(await hasPaidAccess(lead.userId)).toBe(false);

    await storeSubscription(db, lead.userId, {
      id: subscription,
      plan: "business",
      seats: 2,
    });
    await db.queryAs(
      lead.userId,
      "delete from osirus.team_members where team_id = $1 and user_id = $2",
      [teamId, member.userId],
    );
    expect(await plan(member)).toBe("free");
    expect(await plan(lead)).toBe("business");
  });

  it("is not for people outside the team", async () => {
    await paidTeam("Outside");
    const stranger = await seedPerson(db, "SvenOutside");

    expect(await teamSeatOf(stranger.userId)).toBeNull();
    expect(await plan(stranger)).toBe("free");
    expect(await hasPaidAccess(stranger.userId)).toBe(false);
  });

  it("leaves a larger plan of one's own in place", async () => {
    const { member } = await paidTeam("Larger", "team");
    await storeSubscription(db, member.userId, {
      plan: "ultra_100",
      seats: 1,
    });

    expect(await plan(member)).toBe("ultra_100");
    // The person's own subscription is still what billing pages read.
    expect(await currentSubscription(member.userId)).toMatchObject({
      plan: "ultra_100",
    });
  });
});

describe("the owner's numbers", () => {
  it("count seats, not subscriptions, for the plans per seat", async () => {
    const before = await activeSeats();
    const people = await activeSubscriptions();

    await paidTeam("Money", "business", 7);

    const seats = await activeSeats();
    expect(seats.business - before.business).toBe(7);
    expect(seats.team).toBe(before.team);
    // A team does not show up among the plans of one person.
    expect(await activeSubscriptions()).toEqual(people);
    const none = { pro: 0, developer: 0, ultra_100: 0, ultra_200: 0 };
    expect(moneyFlow({ ...none, business: 7 }).revenueEur).toBe(420);
  });
});
