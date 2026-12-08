import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { codeHybrid, executorRoleRefs } from "@/lib/gateway/auto-pick";
import type { MeasuredStat } from "@/lib/gateway/measured";
import {
  resetGatewayModelCache,
  type GatewayModel,
} from "@/lib/gateway/models";
import { GatewayProvider } from "@/lib/gateway/provider";
import {
  UNOROUTER_QUOTA_PER_USD,
  unoRouterCredit,
} from "@/lib/gateway/provider-credit";

// Owner's decision 2026-12-08: on a paid plan, Code's automatic choice is a
// pair. GPT-6 Astra analyses, plans and reviews; GPT-6.1 Sol (a quarter of
// the price per token) carries out the steps. The pair is chosen only while
// its service's balance is known to pay: an unfunded account would refuse
// every call, and a customer's run must not be the one that finds out.

const ASTRA = "unorouter:gpt-6-astra";
const SOL61 = "unorouter:gpt-6.1-sol";
const SOL6 = "unorouter:gpt-6-sol";
const saved = {
  key: process.env.UNOROUTER_API_KEY,
  token: process.env.UNOROUTER_ACCESS_TOKEN,
};

function model(ref: string, options: { free?: boolean } = {}): GatewayModel {
  const [provider, id] = [ref.split(":")[0], ref.split(":").slice(1).join(":")];
  return {
    ref,
    provider,
    providerLabel: provider,
    id,
    name: id,
    vendor: "x",
    free: options.free ?? false,
    reasoning: false,
    contextLength: null,
    inputPerMillionUsd: options.free ? 0 : 1,
    outputPerMillionUsd: options.free ? 0 : 5,
    rank: 11,
  } as GatewayModel;
}

const FREE = model("nvidia:nvidia/nemotron-3-ultra-550b-a55b", { free: true });
const NONE = new Map<string, MeasuredStat>();

/** UnoRouter's account answers its balance (GET /api/user/self). */
async function balance(usd: number) {
  await unoRouterCredit((async () =>
    Response.json({
      success: true,
      data: { quota: usd * UNOROUTER_QUOTA_PER_USD, used_quota: 0 },
    })) as unknown as typeof fetch);
}

function frame(delta: Record<string, unknown>) {
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
}

/** UnoRouter: its list, its balance, and answers naming the model asked. */
function unoRouter(tried: string[], failing = new Set<string>()) {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.endsWith("/models"))
      return Response.json({
        data: [{ id: "gpt-6-astra" }, { id: "gpt-6.1-sol" }],
      });
    if (href.endsWith("/api/user/self"))
      return Response.json({
        success: true,
        data: { quota: 20 * UNOROUTER_QUOTA_PER_USD, used_quota: 0 },
      });
    const asked = String(JSON.parse(String(init?.body)).model);
    tried.push(asked);
    if (failing.has(asked))
      return new Response('{"error":"overloaded"}', { status: 503 });
    return new Response(
      `${frame({ content: `from ${asked}` })}data: [DONE]\n\n`,
      {
        headers: { "content-type": "text/event-stream" },
      },
    );
  }) as typeof fetch;
}

beforeEach(() => {
  process.env.UNOROUTER_API_KEY = "uno-key";
  process.env.UNOROUTER_ACCESS_TOKEN = "uno-access-token";
  resetGatewayModelCache();
});

afterEach(() => {
  for (const [name, value] of [
    ["UNOROUTER_API_KEY", saved.key],
    ["UNOROUTER_ACCESS_TOKEN", saved.token],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  resetGatewayModelCache();
});

describe("Code's pair on a paid plan", () => {
  it("pairs GPT-6 Astra as planner with GPT-6.1 Sol as executor while UnoRouter's balance pays", async () => {
    // Arrange
    await balance(20);
    const pool = [FREE, model(ASTRA), model(SOL6), model(SOL61)];

    // Act
    const pair = codeHybrid(pool, NONE);

    // Assert
    expect(pair?.planner.ref).toBe(ASTRA);
    expect(pair?.executor.ref).toBe(SOL61);
  });

  it("takes GPT-6 Sol as executor when GPT-6.1 Sol is not listed", async () => {
    // Arrange
    await balance(20);

    // Act
    const pair = codeHybrid([FREE, model(ASTRA), model(SOL6)], NONE);

    // Assert
    expect(pair?.executor.ref).toBe(SOL6);
  });

  it("is none while no balance reading says UnoRouter can pay", () => {
    // Arrange: no access token reading (today's production)

    // Act
    const pair = codeHybrid([FREE, model(ASTRA), model(SOL61)], NONE);

    // Assert
    expect(pair).toBeNull();
  });

  it("is none once UnoRouter's balance reads empty", async () => {
    // Arrange
    await balance(0);

    // Act
    const pair = codeHybrid([FREE, model(ASTRA), model(SOL61)], NONE);

    // Assert
    expect(pair).toBeNull();
  });

  it("is none without an executor in the plan, and never takes free copies", async () => {
    // Arrange: GPT-6.1 Sol listed at no price only (rate-limited copies)
    await balance(20);
    const pool = [model(ASTRA), model(SOL61, { free: true })];

    // Act
    const pair = codeHybrid(pool, NONE);

    // Assert
    expect(pair).toBeNull();
  });

  it("passes over an executor production measures failing", async () => {
    // Arrange: a third of GPT-6.1 Sol's calls failed
    await balance(20);
    const measured = new Map<string, MeasuredStat>([
      [SOL61, { calls: 9, failed: 3, p50Ms: 4_000 }],
    ]);

    // Act
    const pair = codeHybrid(
      [model(ASTRA), model(SOL61), model(SOL6)],
      measured,
    );

    // Assert
    expect(pair?.executor.ref).toBe(SOL6);
  });

  it("keeps a slow but answering planner", async () => {
    // Arrange: a planner that thinks long is expected
    await balance(20);
    const measured = new Map<string, MeasuredStat>([
      [ASTRA, { calls: 12, failed: 0, p50Ms: 25_000 }],
    ]);

    // Act
    const pair = codeHybrid([model(ASTRA), model(SOL61)], measured);

    // Assert
    expect(pair?.planner.ref).toBe(ASTRA);
  });
});

describe("a run on Code's pair", () => {
  function pairProvider(fetchImpl: typeof fetch) {
    return new GatewayProvider({
      ref: ASTRA,
      ...executorRoleRefs(ASTRA, SOL61),
      autoFallback: true,
      routeByHealth: true,
      fetchImpl,
    });
  }

  it("sends analysis and review to the planner and the steps to the executor", async () => {
    // Arrange
    const tried: string[] = [];
    const provider = pairProvider(unoRouter(tried));
    const ask = (role: "THINKING" | "VERIFY" | "CODING" | "STRONG" | "FAST") =>
      provider.complete({
        requestId: `${role}-1`,
        role,
        messages: [{ role: "user", content: "Nächster Schritt?" }],
      });

    // Act
    const answers = [
      await ask("THINKING"),
      await ask("VERIFY"),
      await ask("CODING"),
      await ask("STRONG"),
      await ask("FAST"),
    ];

    // Assert
    expect(tried).toEqual([
      "gpt-6-astra",
      "gpt-6-astra",
      "gpt-6.1-sol",
      "gpt-6.1-sol",
      "gpt-6.1-sol",
    ]);
    expect(answers.map((answer) => answer.ref)).toEqual([
      ASTRA,
      ASTRA,
      SOL61,
      SOL61,
      SOL61,
    ]);
    expect(provider.modelId("CODING")).toBe(SOL61);
    expect(provider.modelId("THINKING")).toBe(ASTRA);
  });

  it("falls back from a failing executor to the planner first", async () => {
    // Arrange
    const tried: string[] = [];
    const provider = pairProvider(unoRouter(tried, new Set(["gpt-6.1-sol"])));

    // Act
    const answer = await provider.complete({
      requestId: "step-1",
      role: "CODING",
      messages: [{ role: "user", content: "Nächster Schritt?" }],
    });

    // Assert
    expect(tried.slice(0, 2)).toEqual(["gpt-6.1-sol", "gpt-6-astra"]);
    expect(answer.text).toBe("from gpt-6-astra");
  });

  it("is one model when the run has no executor of its own", () => {
    // Act
    const none = executorRoleRefs(ASTRA, undefined);
    const same = executorRoleRefs(ASTRA, ASTRA);
    const malformed = executorRoleRefs(ASTRA, "not a reference");

    // Assert
    expect([none, same, malformed]).toEqual([{}, {}, {}]);
  });
});
