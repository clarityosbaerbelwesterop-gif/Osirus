import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";

// The owner's economics against the real schema (all migrations, 039
// included): usage rows written by recordGatewayCall, read back as spend
// and savings; subscriptions counted; the low-credit warning stored under
// the notification kind migration 039 allows, as an operator-only alert that
// no inbox shows.

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));
const state = vi.hoisted(() => ({
  credit: null as null | {
    remainingUsd: number;
    totalUsd: number;
    usedUsd: number;
    checkedAt: number;
  },
  mails: [] as Array<{ to: string[]; subject: string }>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
}));
vi.mock("@/lib/gateway/provider-credit", async (load) => ({
  ...(await load<typeof import("@/lib/gateway/provider-credit")>()),
  openRouterCredit: async () => state.credit,
}));
vi.mock("@/lib/mail/send", () => ({
  sendMail: async (message: { to: string[]; subject: string }) => {
    state.mails.push(message);
    return { sent: true, id: "m1" };
  },
}));

const {
  activeSubscriptions,
  cacheSavings,
  checkProviderCredit,
  providerSpendUsd,
} = await import("@/lib/billing/economics");
const { recordGatewayCall } = await import("@/lib/gateway/usage");
type Model = Parameters<typeof recordGatewayCall>[0]["model"];

let db: TestDatabase;
let tenant: TestIdentity;

const claude = {
  provider: "openrouter",
  ref: "openrouter:anthropic/claude-sonnet-5.5",
  id: "anthropic/claude-sonnet-5.5",
  name: "Claude Sonnet 5.5",
  free: false,
  inputPerMillionUsd: 3,
  outputPerMillionUsd: 15,
} as unknown as Model;
const freeModel = {
  provider: "openrouter",
  ref: "openrouter:qwen/qwen3-235b-a22b:free",
  id: "qwen/qwen3-235b-a22b:free",
  name: "Qwen3 235B",
  free: true,
  inputPerMillionUsd: 0,
  outputPerMillionUsd: 0,
} as unknown as Model;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
  tenant = await db.seedTenant("economics");
  const base = {
    identity: tenant,
    surface: "ai",
    sessionId: null,
    status: "completed" as const,
    latencyMs: 900,
  };
  // A paid call, most of its input read from Claude's prompt cache.
  await recordGatewayCall({
    ...base,
    model: claude,
    usage: {
      inputTokens: 120_000,
      cachedInputTokens: 100_000,
      outputTokens: 1_000,
      costUsd: 0.1,
    },
  });
  // The same question again, answered from the answer cache.
  await recordGatewayCall({
    ...base,
    model: claude,
    cached: true,
    usage: { inputTokens: 1_000, outputTokens: 1_000 },
  });
  // A free model costs Osirus nothing.
  await recordGatewayCall({
    ...base,
    model: freeModel,
    usage: { inputTokens: 5_000, outputTokens: 500 },
  });
  // A failed call: the model refused before producing anything. It must be
  // recorded (for diagnostics) but must not spend the person's budget.
  // Production 2026-12-04: a GPT 6 call on the Ultra plan failed and the
  // failed request consumed the whole quota.
  await recordGatewayCall({
    ...base,
    status: "failed",
    model: claude,
    usage: { inputTokens: 1_000, outputTokens: 0 },
    errorCode: "insufficient_credit",
  });
}, 120_000);

afterAll(async () => {
  await db?.close();
});

describe("owner sign-ins (osirus.verified_owner_ids)", () => {
  it("count only with a verified address, and only for the system caller", async () => {
    const { isOwnerUser } = await import("@/lib/gateway/owners");
    const verified = await db.seedTenant("owner-verified");
    const unverified = await db.seedTenant("owner-unverified");
    await db.raw(
      `update neon_auth."user" set email = $2, "emailVerified" = true where id = $1`,
      [verified.userId, "boss@example.test"],
    );
    await db.raw(`update neon_auth."user" set email = $2 where id = $1`, [
      unverified.userId,
      "boss2@example.test",
    ]);
    process.env.OSIRUS_OWNER_EMAILS = "Boss@example.test, boss2@example.test";
    expect(await isOwnerUser(verified.userId)).toBe(true);
    expect(await isOwnerUser(unverified.userId)).toBe(false);
    // A person's own request cannot ask.
    await expect(
      db.queryAs(
        verified.userId,
        `select * from osirus.verified_owner_ids(array['boss@example.test'])`,
      ),
    ).rejects.toThrow(/system caller only/);
    delete process.env.OSIRUS_OWNER_EMAILS;
  });
});

describe("the owner's economics on the real schema", () => {
  it("counts only paid, uncached OpenRouter calls as spend", async () => {
    expect(await providerSpendUsd(7)).toBeCloseTo(0.1, 6);
  });

  it("charges a failed call nothing, while recording it for diagnostics", async () => {
    const rows = await db.raw<{
      status: string;
      estimated_cost_usd: string | number | null;
      error_code: string | null;
    }>(
      // The failed call itself: the seed rows share a timestamp, so "the
      // newest" was any of them (a flaky pick, seen 2026-12-07).
      `select status, estimated_cost_usd, error_code
         from osirus.model_calls
        where request_metadata->>'gateway' = 'true'
          and error_code = 'insufficient_credit'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("failed");
    // The failure is recorded; its cost is not charged against the budget.
    expect(Number(rows[0]!.estimated_cost_usd)).toBe(0);
    expect(rows[0]!.error_code).toBe("insufficient_credit");
  });

  it("adds up what the answer cache and the prompt cache saved", async () => {
    const savings = await cacheSavings(30);
    expect(savings.cachedAnswers).toBe(1);
    // 1k in at 3 $/M + 1k out at 15 $/M, not called.
    expect(savings.answersUsd).toBeCloseTo(0.018, 6);
    // 100k cached at 3 $/M, 90 % off.
    expect(savings.promptUsd).toBeCloseTo(0.27, 6);
    expect(savings.cachedInputTokens).toBe(100_000);
  });

  it("counts the subscriptions people pay for now", async () => {
    const other = await db.seedTenant("economics-other");
    await db.raw(
      `insert into osirus.billing_subscriptions
         (stripe_subscription_id, user_id, stripe_customer_id, plan, status)
       values ('sub_a', $1, 'cus_a', 'pro', 'active'),
              ('sub_b', $2, 'cus_b', 'developer', 'canceled')`,
      [tenant.userId, other.userId],
    );
    expect(await activeSubscriptions()).toEqual({
      pro: 1,
      developer: 0,
      ultra_100: 0,
      ultra_200: 0,
    });
  });

  it("stores the low-credit warning for a verified owner, once a day", async () => {
    await db.raw(
      `update neon_auth."user" set email = $2, "emailVerified" = true where id = $1`,
      [tenant.userId, "owner@example.test"],
    );
    process.env.OSIRUS_OWNER_EMAILS = "owner@example.test";
    // 0.1 $ spent in seven days; 0.01 $ left lasts under a day.
    state.credit = {
      remainingUsd: 0.01,
      totalUsd: 10,
      usedUsd: 9.99,
      checkedAt: 0,
    };
    const now = new Date("2026-12-02T08:00:00Z");
    const first = await checkProviderCredit(now);
    expect(first).toMatchObject({
      checked: true,
      low: true,
      notified: 1,
      mailed: true,
    });
    const rows = await db.raw<{ kind: string; title: string }>(
      `select kind, title from osirus.notifications where user_id = $1`,
      [tenant.userId],
    );
    expect(rows).toEqual([
      {
        kind: "provider_credit_low",
        title: "OpenRouter-Guthaben aufgebraucht: Top-Modelle sind aus",
      },
    ]);
    const again = await checkProviderCredit(now);
    expect(again).toMatchObject({ notified: 0, mailed: false });
    expect(state.mails).toHaveLength(1);
    delete process.env.OSIRUS_OWNER_EMAILS;
  });

  it("keeps the low-credit warning out of the owner's inbox and its badge", async () => {
    // Arrange: a verified owner whose provider credit is used up today
    const { listNotifications } = await import("@/lib/product/notifications");
    const { shellCounts } = await import("@/lib/product/shell");
    await db.raw(
      `update neon_auth."user" set email = $2, "emailVerified" = true where id = $1`,
      [tenant.userId, "owner@example.test"],
    );
    process.env.OSIRUS_OWNER_EMAILS = "owner@example.test";
    state.credit = { remainingUsd: 0, totalUsd: 10, usedUsd: 10, checkedAt: 0 };
    const check = await checkProviderCredit(new Date("2026-12-16T03:05:00Z"));
    expect(check).toMatchObject({ low: true, notified: 1 });

    // Act: what the inbox page, its API and the navigation badge read
    const inbox = await listNotifications(tenant);
    const counts = await shellCounts(tenant);

    // Assert: the alert is about running Osirus, not the owner's work
    expect(inbox.map((n): string => n.kind)).not.toContain(
      "provider_credit_low",
    );
    expect(counts.inbox).toBe(0);
    delete process.env.OSIRUS_OWNER_EMAILS;
  });
});

describe("a run's model calls", () => {
  it("count under the service that served them, not all under UnoRouter", async () => {
    // Arrange: an OpenRouter call (5 cents), an UnoRouter catalog call (2
    // cents) and an UnoRouter free model, recorded the way a run records them
    const { RuntimeRepository } = await import("@/lib/runtime/repository");
    const { runId, stageId } = await db.seedRun(tenant);
    const repository = new RuntimeRepository(tenant.userId);
    const before = await providerSpendUsd(7, "unorouter");
    const calls = [
      ["openrouter:anthropic/claude-sonnet-5.5", 0.05],
      ["glm-5.3-flash", 0.02],
      ["gemma-4-12b:free", 0],
    ] as const;
    for (const [model, cost] of calls) {
      const id = await repository.createModelCall({
        organizationId: tenant.organizationId,
        workspaceId: tenant.workspaceId,
        runId,
        stageId,
        model,
        role: "STRONG",
      });
      await repository.finishModelCall(id, {
        status: "completed",
        inputTokens: 1_000,
        outputTokens: 100,
        cost,
      });
    }

    // Act
    const unoSpent = (await providerSpendUsd(7, "unorouter")) - before;
    const rows = await db.raw<{ model: string; provider: string }>(
      `select model, provider from osirus.model_calls
        where run_id = $1::uuid order by model`,
      [runId],
    );

    // Assert
    expect(rows).toEqual([
      { model: "gemma-4-12b:free", provider: "unorouter" },
      { model: "glm-5.3-flash", provider: "unorouter" },
      {
        model: "openrouter:anthropic/claude-sonnet-5.5",
        provider: "openrouter",
      },
    ]);
    expect(unoSpent).toBeCloseTo(0.02, 6);
  });
});
