import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Owner's decision 2026-12-08: UnoRouter carries the paid models it serves
// through channels that keep no prompts, and its balance switches them on
// and off like OpenRouter's. Its account route answers the balance only to
// the account's access token, in quota units (500,000 = 1 $).

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({
  queryAs: async () => [],
  querySystem: async () => [],
}));

const { knownUnoRouterFunding, unoRouterCredit } =
  await import("@/lib/gateway/provider-credit");
const { listGatewayModels, resetGatewayModelCache } =
  await import("@/lib/gateway/models");
const { creditWarning, unoRouterPlanAdvice } =
  await import("@/lib/billing/economics");

const SELF_URL = "https://api.unorouter.com/api/user/self";
const MODELS_URL = "https://api.unorouter.com/v1/models";
const KEYS = [
  "UNOROUTER_API_KEY",
  "UNOROUTER_ACCESS_TOKEN",
  "UNOROUTER_BASE_URL",
  "OPENROUTER_API_KEY",
  "NVIDIA_API_KEY",
  "OSIRUS_UNFUNDED_PROVIDERS",
];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  process.env.UNOROUTER_API_KEY = "uno-key";
  process.env.UNOROUTER_ACCESS_TOKEN = "uno-access-token";
  resetGatewayModelCache();
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  resetGatewayModelCache();
});

/** UnoRouter answering its account route with this many quota units. */
function unoRouter(quota: () => number | Response) {
  const calls: Array<{ url: string; auth: string | null }> = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({
      url,
      auth: new Headers(init?.headers).get("authorization"),
    });
    if (url === SELF_URL) {
      const value = quota();
      if (value instanceof Response) return value;
      return Response.json({
        success: true,
        message: "",
        data: { id: 1, quota: value, used_quota: 4_231_900 },
      });
    }
    if (url === MODELS_URL)
      return Response.json({
        data: [{ id: "gpt-6-sol" }, { id: "gemma-4-12b:free" }],
      });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { impl, calls };
}

describe("UnoRouter's balance", () => {
  it("reads in dollars from the account's quota units, with the access token", async () => {
    // Arrange: 265,000 units left
    const { impl, calls } = unoRouter(() => 265_000);

    // Act
    const credit = await unoRouterCredit(impl, 1_000);

    // Assert
    expect(credit).toMatchObject({ remainingUsd: 0.53, usedUsd: 8.4638 });
    expect(calls[0]).toEqual({
      url: SELF_URL,
      auth: "Bearer uno-access-token",
    });
    expect(knownUnoRouterFunding(1_000)).toBe(true);
  });

  it("is never asked with the token on another host than UnoRouter's", async () => {
    // Arrange: the gateway's UnoRouter calls go through a configured proxy
    process.env.UNOROUTER_BASE_URL = "https://proxy.example.com/v1";
    const { impl, calls } = unoRouter(() => 265_000);

    // Act
    const credit = await unoRouterCredit(impl, 1_000);

    // Assert
    expect(credit).toBeNull();
    expect(calls).toEqual([]);
  });

  it("is no reading when a bot challenge answers HTML", async () => {
    // Arrange
    const { impl } = unoRouter(
      () =>
        new Response("<!doctype html><title>Just a moment</title>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );

    // Act
    const credit = await unoRouterCredit(impl, 1_000);

    // Assert
    expect(credit).toBeNull();
    expect(knownUnoRouterFunding(1_000)).toBeNull();
  });

  it("takes its paid models off when empty and offers them again after a top-up", async () => {
    // Arrange: an empty balance (below the half dollar a call may need)
    let units = 100_000;
    const { impl } = unoRouter(() => units);

    // Act
    const empty = await listGatewayModels({ fetchImpl: impl });
    units = 10_000_000; // a 20 $ top-up
    resetGatewayModelCache();
    const funded = await listGatewayModels({ fetchImpl: impl });

    // Assert
    const refs = (list: typeof empty) => list.models.map((model) => model.ref);
    expect(refs(empty)).not.toContain("unorouter:gpt-6-sol");
    expect(refs(empty)).toContain("unorouter:gemma-4-12b:free");
    expect(refs(funded)).toContain("unorouter:gpt-6-sol");
  });
});

describe("the UnoRouter subscription advice", () => {
  it("names the largest plan a week of spend uses up, and none below the smallest", () => {
    // Arrange: weekly spend against weekly credit of 10, 25 and 50 $
    const weeks = [9.99, 10, 30, 60];

    // Act
    const plans = weeks.map((spent) => unoRouterPlanAdvice(spent).plan);

    // Assert
    expect(plans).toEqual([null, "Starter", "Pro", "Scale"]);
  });

  it("tells the owner where to top up and which plan doubles the credit", () => {
    // Arrange
    const input = {
      remainingUsd: 3,
      spentWeekUsd: 30,
      daysLeft: 0.7,
      topUp: { belowUsd: 30, amountUsd: 10 },
      provider: "unorouter" as const,
    };

    // Act
    const warning = creditWarning(input);

    // Assert
    expect(warning.title).toBe("UnoRouter-Guthaben reicht noch etwa 0 Tage");
    expect(warning.body).toContain("Abo Pro");
    expect(warning.body).toContain("übrigen Anbieter");
  });
});
