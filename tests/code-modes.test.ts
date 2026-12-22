import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BillingPlan } from "@/lib/billing/config";
import type { QuotaStatus } from "@/lib/billing/quota";
import type { ModelAccess } from "@/lib/gateway/access";
import { automaticPick } from "@/lib/gateway/auto-pick";
import {
  codeModeEntries,
  codeModeOfPublicId,
  codeModeProviderOptions,
  codeModePublicId,
  codeStandardEntry,
  codeStandardPublicId,
  isCodeStandard,
  resolveCodeMode,
} from "@/lib/gateway/code-modes";
import type { MeasuredStat } from "@/lib/gateway/measured";
import {
  resetGatewayModelCache,
  type GatewayModel,
} from "@/lib/gateway/models";
import { GatewayProvider } from "@/lib/gateway/provider";
import {
  groupModels,
  type PickerModel,
} from "@/components/agents-chat/model-picker";
import {
  UNOROUTER_QUOTA_PER_USD,
  openRouterCredit,
  unoRouterCredit,
} from "@/lib/gateway/provider-credit";

// Code's modes (owner's decisions 2026-12-08). Hybrid, every paid plan and
// their Auto: GPT-6 Astra analyses, plans and reviews; GPT-6.1 Sol carries
// out the steps. Ultra, chosen in the picker on Ultra 100 and Ultra 200:
// Claude Fable 5.2 and GPT-6.2 Astra plan and review in turn, the newest
// Claude Opus writes the code, Grok and GPT-6.1 Sol answer the other steps.
// A mode is offered only while its executors' services are known to pay: an
// unfunded account would refuse every call, and a customer's run must not be
// the one that finds out. A missing planner is stood in for.

const ASTRA = "unorouter:gpt-6-astra";
const SOL61 = "unorouter:gpt-6.1-sol";
const SOL6 = "unorouter:gpt-6-sol";
const ASTRA62 = "unorouter:gpt-6.2-astra";
const GROK47 = "unorouter:grok-4.7";
const GROK45 = "unorouter:grok-4.5";
const FABLE = "openrouter:anthropic/claude-fable-5.2";
const OPUS55 = "openrouter:anthropic/claude-opus-5.5";
const OPUS5 = "openrouter:anthropic/claude-opus-5";
const OPUS48 = "openrouter:anthropic/claude-opus-4.8";
const OR_ASTRA62 = "openrouter:openai/gpt-6.2-astra";
const OR_SOL61 = "openrouter:openai/gpt-6.1-sol";
const OR_GROK47 = "openrouter:x-ai/grok-4.7";
const ENV = [
  "UNOROUTER_API_KEY",
  "UNOROUTER_ACCESS_TOKEN",
  "OPENROUTER_API_KEY",
  "OPENROUTER_MANAGEMENT_KEY",
] as const;
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));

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
const HYBRID_POOL = [FREE, model(ASTRA), model(SOL6), model(SOL61)];
const ULTRA_POOL = [
  ...HYBRID_POOL,
  model(ASTRA62),
  model(GROK45),
  model(GROK47),
  model(OPUS48),
  model(FABLE),
  model(OPUS55),
  model(OPUS5),
  model(OR_ASTRA62),
  model(OR_SOL61),
  model(OR_GROK47),
];
const NONE = new Map<string, MeasuredStat>();
const OWNER: ModelAccess = { unlimited: true, freeOnly: false, quota: null };

function on(plan: BillingPlan | null): ModelAccess {
  return {
    unlimited: false,
    freeOnly: plan === "free",
    quota: { plan } as QuotaStatus,
  };
}

/** UnoRouter's account answers its balance (GET /api/user/self). */
async function fundUnoRouter(usd: number) {
  await unoRouterCredit((async () =>
    Response.json({
      success: true,
      data: { quota: usd * UNOROUTER_QUOTA_PER_USD, used_quota: 0 },
    })) as unknown as typeof fetch);
}

/** OpenRouter answers its balance (GET /credits, a management key). */
async function fundOpenRouter(usd: number) {
  await openRouterCredit((async () =>
    Response.json({
      data: { total_credits: usd, total_usage: 0 },
    })) as unknown as typeof fetch);
}

beforeEach(() => {
  process.env.UNOROUTER_API_KEY = "uno-key";
  process.env.UNOROUTER_ACCESS_TOKEN = "uno-access-token";
  process.env.OPENROUTER_API_KEY = "or-key";
  process.env.OPENROUTER_MANAGEMENT_KEY = "or-management-key";
  resetGatewayModelCache();
});

afterEach(() => {
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetGatewayModelCache();
});

describe("Hybrid on a paid plan", () => {
  it("plans and reviews on GPT-6 Astra and runs every step on GPT-6.1 Sol while UnoRouter's balance pays", async () => {
    // Arrange
    await fundUnoRouter(20);

    // Act
    const mode = resolveCodeMode("hybrid", HYBRID_POOL, NONE, on("pro"));

    // Assert
    expect(mode).toEqual({
      id: "hybrid",
      pin: ASTRA,
      roles: {
        THINKING: [ASTRA],
        VERIFY: [ASTRA],
        CODING: [SOL61],
        STRONG: [SOL61],
        FAST: [SOL61],
        RESEARCH: [SOL61],
        MATH: [SOL61],
      },
      fallbacks: {},
    });
  });

  it("runs the steps on GPT-6 Sol when GPT-6.1 Sol is not listed", async () => {
    // Arrange
    await fundUnoRouter(20);

    // Act
    const mode = resolveCodeMode(
      "hybrid",
      [FREE, model(ASTRA), model(SOL6)],
      NONE,
      on("developer"),
    );

    // Assert
    expect(mode?.roles.CODING).toEqual([SOL6]);
  });

  it("is none while no balance reading says UnoRouter can pay", () => {
    // Arrange: no access token reading (today's production)

    // Act
    const mode = resolveCodeMode("hybrid", HYBRID_POOL, NONE, on("pro"));

    // Assert
    expect(mode).toBeNull();
  });

  it("is none once UnoRouter's balance reads empty", async () => {
    // Arrange
    await fundUnoRouter(0);

    // Act
    const mode = resolveCodeMode("hybrid", HYBRID_POOL, NONE, on("pro"));

    // Assert
    expect(mode).toBeNull();
  });

  it("is none without a paid executor, and never takes free copies", async () => {
    // Arrange: GPT-6.1 Sol listed at no price only (rate-limited copies)
    await fundUnoRouter(20);
    const pool = [model(ASTRA), model(SOL61, { free: true })];

    // Act
    const mode = resolveCodeMode("hybrid", pool, NONE, on("pro"));

    // Assert
    expect(mode).toBeNull();
  });

  it("passes over an executor production measures failing", async () => {
    // Arrange: a third of GPT-6.1 Sol's calls failed
    await fundUnoRouter(20);
    const measured = new Map<string, MeasuredStat>([
      [SOL61, { calls: 9, failed: 3, p50Ms: 4_000 }],
    ]);

    // Act
    const mode = resolveCodeMode("hybrid", HYBRID_POOL, measured, on("pro"));

    // Assert
    expect(mode?.roles.CODING).toEqual([SOL6]);
  });

  it("keeps a slow but answering planner", async () => {
    // Arrange: a planner that thinks long is expected
    await fundUnoRouter(20);
    const measured = new Map<string, MeasuredStat>([
      [ASTRA, { calls: 12, failed: 0, p50Ms: 25_000 }],
    ]);

    // Act
    const mode = resolveCodeMode("hybrid", HYBRID_POOL, measured, on("pro"));

    // Assert
    expect(mode?.pin).toBe(ASTRA);
  });

  it("is on every paid plan, never on the free plan or without a plan", async () => {
    // Arrange
    await fundUnoRouter(20);
    const resolve = (access: ModelAccess) =>
      resolveCodeMode("hybrid", HYBRID_POOL, NONE, access)?.id ?? null;

    // Act
    const paid = (["pro", "developer", "ultra_100", "ultra_200"] as const).map(
      (plan) => resolve(on(plan)),
    );
    const unpaid = [resolve(on("free")), resolve(on(null))];

    // Assert
    expect(paid).toEqual(["hybrid", "hybrid", "hybrid", "hybrid"]);
    expect(unpaid).toEqual([null, null]);
  });
});

describe("a mode whose planner is missing", () => {
  const kimi = model("nvidia:moonshotai/kimi-k3", { free: true });

  it("has the strongest model with credit plan and review, and keeps its executor", async () => {
    // Arrange: GPT-6 Astra is not listed.
    await fundUnoRouter(20);
    const pool = [FREE, kimi, model(SOL61)];

    // Act
    const mode = resolveCodeMode("hybrid", pool, NONE, on("pro"));

    // Assert: what Osirus Auto would take from the same models.
    const auto = automaticPick(pool, NONE, { coding: true })!.ref;
    expect(mode).toMatchObject({
      id: "hybrid",
      pin: auto,
      roles: { THINKING: [auto], VERIFY: [auto], CODING: [SOL61] },
    });
  });

  it("passes over a planner production measures failing", async () => {
    await fundUnoRouter(20);
    const measured = new Map<string, MeasuredStat>([
      [ASTRA, { calls: 12, failed: 6, p50Ms: 4_000 }],
    ]);

    const mode = resolveCodeMode("hybrid", HYBRID_POOL, measured, on("pro"));

    expect(mode?.pin).toBeDefined();
    expect(mode?.pin).not.toBe(ASTRA);
    expect(mode?.roles.CODING).toEqual([SOL61]);
  });

  it("never takes a paid model whose service is not known to pay", async () => {
    // Arrange: only UnoRouter has credit; OpenRouter's planner is stronger.
    await fundUnoRouter(20);
    const pool = [model(OR_ASTRA62), model(OPUS55), model(SOL61)];

    const mode = resolveCodeMode("hybrid", pool, NONE, on("pro"));

    expect(mode?.pin).toBe(SOL61);
  });

  it("keeps two different planners in Ultra, and the picker names neither", async () => {
    // Arrange: no Fable.
    await fundUnoRouter(20);
    await fundOpenRouter(20);
    const pool = ULTRA_POOL.filter((entry) => entry.ref !== FABLE);

    // Act
    const mode = resolveCodeMode("ultra", pool, NONE, on("ultra_100"));
    const [entry] = codeModeEntries(pool, NONE, on("ultra_100"));

    // Assert
    expect(new Set(mode?.roles.THINKING).size).toBe(2);
    expect(mode?.roles.THINKING).toContain(ASTRA62);
    expect(entry?.name).toBe("Ultra");
    expect(entry?.description).not.toMatch(/Fable|Astra/);
  });
});

describe("Ultra", () => {
  it("is on Ultra 100, Ultra 200 and the owner's account, not on Pro or Developer", async () => {
    // Arrange
    await fundUnoRouter(20);
    await fundOpenRouter(20);
    const resolve = (access: ModelAccess) =>
      resolveCodeMode("ultra", ULTRA_POOL, NONE, access)?.id ?? null;

    // Act
    const offered = [on("ultra_100"), on("ultra_200"), OWNER].map(resolve);
    const refused = [on("pro"), on("developer"), on("free"), on(null)].map(
      resolve,
    );

    // Assert
    expect(offered).toEqual(["ultra", "ultra", "ultra"]);
    expect(refused).toEqual([null, null, null, null]);
  });

  it("plans and reviews on Fable and Astra in turn, codes on the newest Opus, and backs each executor with the others", async () => {
    // Arrange
    await fundUnoRouter(20);
    await fundOpenRouter(20);

    // Act
    const mode = resolveCodeMode("ultra", ULTRA_POOL, NONE, on("ultra_200"));

    // Assert
    expect(mode).toEqual({
      id: "ultra",
      pin: FABLE,
      roles: {
        THINKING: [FABLE, ASTRA62],
        VERIFY: [ASTRA62, FABLE],
        CODING: [OPUS55],
        STRONG: [SOL61],
        FAST: [GROK47],
        RESEARCH: [GROK47],
        MATH: [SOL61],
      },
      fallbacks: {
        CODING: [SOL61, GROK47],
        STRONG: [OPUS55, GROK47],
        FAST: [SOL61, OPUS55],
        RESEARCH: [SOL61, OPUS55],
        MATH: [OPUS55, GROK47],
      },
    });
  });

  it("codes on the newest Opus OpenRouter lists, comparing versions as numbers", async () => {
    // Arrange: 5.10 is newer than 5.9, though it sorts before it as text
    await fundUnoRouter(20);
    await fundOpenRouter(20);
    const pool = [
      ...ULTRA_POOL.filter((entry) => !entry.id.includes("claude-opus")),
      model("openrouter:anthropic/claude-opus-5.9"),
      model("openrouter:anthropic/claude-opus-5.10-fast"),
      model("openrouter:anthropic/claude-opus-5.10"),
      model("openrouter:anthropic/claude-opus-6", { free: true }),
    ];

    // Act
    const mode = resolveCodeMode("ultra", pool, NONE, on("ultra_100"));

    // Assert
    expect(mode?.roles.CODING).toEqual([
      "openrouter:anthropic/claude-opus-5.10",
    ]);
  });

  it("passes over a failing Opus for the next newest", async () => {
    // Arrange
    await fundUnoRouter(20);
    await fundOpenRouter(20);
    const measured = new Map<string, MeasuredStat>([
      [OPUS55, { calls: 8, failed: 4, p50Ms: 9_000 }],
    ]);

    // Act
    const mode = resolveCodeMode(
      "ultra",
      ULTRA_POOL,
      measured,
      on("ultra_100"),
    );

    // Assert
    expect(mode?.roles.CODING).toEqual([OPUS5]);
  });

  it("is none while no balance reading says OpenRouter can pay, since Claude runs only there", async () => {
    // Arrange: UnoRouter funded, OpenRouter unread (no management key)
    delete process.env.OPENROUTER_MANAGEMENT_KEY;
    await fundUnoRouter(20);

    // Act
    const mode = resolveCodeMode("ultra", ULTRA_POOL, NONE, on("ultra_200"));
    const hybrid = resolveCodeMode("hybrid", ULTRA_POOL, NONE, on("ultra_200"));

    // Assert
    expect(mode).toBeNull();
    expect(hybrid?.id).toBe("hybrid");
  });

  it("runs whole on OpenRouter while UnoRouter cannot pay", async () => {
    // Arrange
    await fundUnoRouter(0);
    await fundOpenRouter(20);

    // Act
    const mode = resolveCodeMode("ultra", ULTRA_POOL, NONE, on("ultra_100"));

    // Assert
    expect(mode?.roles).toEqual({
      THINKING: [FABLE, OR_ASTRA62],
      VERIFY: [OR_ASTRA62, FABLE],
      CODING: [OPUS55],
      STRONG: [OR_SOL61],
      FAST: [OR_GROK47],
      RESEARCH: [OR_GROK47],
      MATH: [OR_SOL61],
    });
  });

  it("never takes Claude through UnoRouter, which carries it only with a transfer consent", async () => {
    // Arrange: Fable, then Opus, listed on UnoRouter only
    await fundUnoRouter(20);
    await fundOpenRouter(20);
    const onlyOnUnoRouter = (family: string, id: string) => [
      ...ULTRA_POOL.filter(
        (entry) =>
          !(entry.provider === "openrouter" && entry.id.includes(family)),
      ),
      model(`unorouter:${id}`),
    ];

    // Act
    const withoutFable = resolveCodeMode(
      "ultra",
      onlyOnUnoRouter("claude-fable", "claude-fable-5.2"),
      NONE,
      on("ultra_200"),
    );
    const withoutOpus = resolveCodeMode(
      "ultra",
      onlyOnUnoRouter("claude-opus", "claude-opus-5.5"),
      NONE,
      on("ultra_200"),
    );

    // Assert: another model plans in Fable's place, and nothing codes in
    // Opus's.
    const planners = withoutFable?.roles.THINKING ?? [];
    expect(planners).toHaveLength(2);
    expect(planners.join()).not.toContain("claude-fable");
    expect(withoutOpus).toBeNull();
  });
});

describe("the picker's modes", () => {
  it("lists Ultra on Ultra 100 under an id that names no model, and never Hybrid, which runs behind Auto", async () => {
    // Arrange
    await fundUnoRouter(20);
    await fundOpenRouter(20);

    // Act
    const pro = codeModeEntries(ULTRA_POOL, NONE, on("pro"));
    const ultra = codeModeEntries(ULTRA_POOL, NONE, on("ultra_100"));

    // Assert
    expect(pro).toEqual([]);
    expect(ultra.map((entry) => entry.name)).toEqual([
      "Ultra · Fable, Astra, Opus, Grok, Sol",
    ]);
    expect(ultra.map((entry) => codeModeOfPublicId(entry.id))).toEqual([
      "ultra",
    ]);
    expect(ultra.every((entry) => entry.mode && !entry.free)).toBe(true);
    expect(JSON.stringify(ultra)).not.toMatch(/unorouter|openrouter|mode:/);
  });

  it("lists none while no balance is known", () => {
    // Act
    const entries = codeModeEntries(ULTRA_POOL, NONE, on("ultra_200"));

    // Assert
    expect(entries).toEqual([]);
  });

  it("knows no mode behind a model's id or a made-up one", () => {
    // Act
    const found = [
      codeModeOfPublicId(codeModePublicId("ultra")),
      codeModeOfPublicId("m_0000000000000000"),
      codeModeOfPublicId(""),
    ];

    // Assert
    expect(found).toEqual(["ultra", null, null]);
  });
});

describe("Osirus Standard", () => {
  it("is offered on every plan under an id that names no model, free with the free plan", () => {
    // Arrange
    const paid = { freeOnly: false } as ModelAccess;
    const free = { freeOnly: true } as ModelAccess;

    // Act
    const entries = [codeStandardEntry(paid), codeStandardEntry(free)];

    // Assert
    expect(
      entries.map((entry) => [entry.name, entry.mode, entry.free]),
    ).toEqual([
      ["Osirus Standard", true, false],
      ["Osirus Standard", true, true],
    ]);
    expect(entries[0]!.id).toBe(codeStandardPublicId());
    expect(entries[0]!.id).toMatch(/^m_/);
    expect(JSON.stringify(entries)).not.toMatch(/mode:|standard/);
  });

  it("is known by its own id only, never by a mode's, a model's or an empty one", () => {
    // Act
    const known = [
      isCodeStandard(codeStandardPublicId()),
      isCodeStandard(codeModePublicId("ultra")),
      isCodeStandard("m_0000000000000000"),
      isCodeStandard(""),
    ];

    // Assert
    expect(known).toEqual([true, false, false, false]);
    expect(codeModeOfPublicId(codeStandardPublicId())).toBeNull();
  });
});

describe("a stage's mode options", () => {
  const stored = {
    id: "ultra",
    pin: FABLE,
    roles: {
      THINKING: [FABLE, ASTRA62],
      VERIFY: [ASTRA62, FABLE],
      CODING: [OPUS55],
    },
    fallbacks: { CODING: [SOL61, GROK47] },
  };

  it("gives each role its models and fallbacks", () => {
    // Act
    const options = codeModeProviderOptions(FABLE, stored);

    // Assert
    expect(options).toEqual({
      roleRefs: {
        THINKING: [FABLE, ASTRA62],
        VERIFY: [ASTRA62, FABLE],
        CODING: [OPUS55],
      },
      roleFallbacks: { CODING: [SOL61, GROK47] },
    });
  });

  it("gives none for another pin, a malformed value or a reference that is not a model", () => {
    // Act
    const results = [
      codeModeProviderOptions(ASTRA, stored),
      codeModeProviderOptions(FABLE, undefined),
      codeModeProviderOptions(FABLE, "ultra"),
      codeModeProviderOptions(FABLE, { ...stored, roles: { CODING: [] } }),
      codeModeProviderOptions(FABLE, {
        ...stored,
        roles: { CODING: ["not a reference"] },
      }),
    ];

    // Assert
    expect(results).toEqual([{}, {}, {}, {}, {}]);
  });

  it("drops a role whose models are not all references and keeps the others", () => {
    // Act
    const options = codeModeProviderOptions(FABLE, {
      ...stored,
      roles: { ...stored.roles, VERIFY: [ASTRA62, 42] },
      fallbacks: { CODING: "unorouter:gpt-6.1-sol" },
    });

    // Assert
    expect(options).toEqual({
      roleRefs: { THINKING: [FABLE, ASTRA62], CODING: [OPUS55] },
    });
  });
});

function frame(delta: Record<string, unknown>) {
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
}

/** Both services: their lists, balances, and answers naming the model asked. */
function services(tried: string[], failing = new Set<string>()) {
  return (async (url: RequestInfo | URL, init?: RequestInit) => {
    const href = String(url);
    // Balances unread: the listing stays as the services list it.
    if (href.endsWith("/credits") || href.endsWith("/api/user/self"))
      return new Response("not found", { status: 404 });
    if (href.endsWith("/models"))
      return Response.json({
        data: href.includes("openrouter.ai")
          ? [
              { id: "anthropic/claude-fable-5.2" },
              { id: "anthropic/claude-opus-5.5" },
            ]
          : [
              { id: "gpt-6-astra" },
              { id: "gpt-6.1-sol" },
              { id: "gpt-6.2-astra" },
              { id: "grok-4.7" },
            ],
      });
    const asked = String(JSON.parse(String(init?.body)).model);
    tried.push(asked);
    if (failing.has(asked))
      return new Response('{"error":"overloaded"}', { status: 503 });
    return new Response(
      `${frame({ content: `from ${asked}` })}data: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } },
    );
  }) as typeof fetch;
}

describe("a run in a mode", () => {
  function hybridProvider(fetchImpl: typeof fetch) {
    return new GatewayProvider({
      ref: ASTRA,
      ...codeModeProviderOptions(ASTRA, {
        id: "hybrid",
        pin: ASTRA,
        roles: {
          THINKING: [ASTRA],
          VERIFY: [ASTRA],
          CODING: [SOL61],
          STRONG: [SOL61],
          FAST: [SOL61],
        },
        fallbacks: {},
      }),
      autoFallback: true,
      routeByHealth: true,
      fetchImpl,
    });
  }

  function ultraProvider(fetchImpl: typeof fetch) {
    return new GatewayProvider({
      ref: FABLE,
      ...codeModeProviderOptions(FABLE, {
        id: "ultra",
        pin: FABLE,
        roles: {
          THINKING: [FABLE, ASTRA62],
          VERIFY: [ASTRA62, FABLE],
          CODING: [OPUS55],
          FAST: [GROK47],
        },
        fallbacks: { CODING: [SOL61, GROK47], FAST: [SOL61, OPUS55] },
      }),
      autoFallback: true,
      routeByHealth: true,
      fetchImpl,
    });
  }

  const ask = (
    provider: GatewayProvider,
    role: "THINKING" | "VERIFY" | "CODING" | "STRONG" | "FAST",
    index = 1,
  ) =>
    provider.complete({
      requestId: `${role}-${index}`,
      role,
      messages: [{ role: "user", content: "Nächster Schritt?" }],
    });

  it("Hybrid sends analysis and review to Astra and the steps to Sol", async () => {
    // Arrange
    const tried: string[] = [];
    const provider = hybridProvider(services(tried));

    // Act
    for (const role of [
      "THINKING",
      "VERIFY",
      "CODING",
      "STRONG",
      "FAST",
    ] as const)
      await ask(provider, role);

    // Assert
    expect(tried).toEqual([
      "gpt-6-astra",
      "gpt-6-astra",
      "gpt-6.1-sol",
      "gpt-6.1-sol",
      "gpt-6.1-sol",
    ]);
    expect(provider.modelId("CODING")).toBe(SOL61);
    expect(provider.modelId("THINKING")).toBe(ASTRA);
  });

  it("Hybrid falls back from a failing Sol to Astra first", async () => {
    // Arrange
    const tried: string[] = [];
    const provider = hybridProvider(services(tried, new Set(["gpt-6.1-sol"])));

    // Act
    const answer = await ask(provider, "CODING");

    // Assert
    expect(tried.slice(0, 2)).toEqual(["gpt-6.1-sol", "gpt-6-astra"]);
    expect(answer.text).toBe("from gpt-6-astra");
  });

  it("Ultra alternates planning between Fable and Astra and reviews with the other first", async () => {
    // Arrange
    const tried: string[] = [];
    const provider = ultraProvider(services(tried));

    // Act
    const next = [provider.modelId("THINKING")];
    await ask(provider, "THINKING", 1);
    next.push(provider.modelId("THINKING"));
    await ask(provider, "VERIFY", 1);
    await ask(provider, "THINKING", 2);
    await ask(provider, "VERIFY", 2);
    await ask(provider, "THINKING", 3);

    // Assert
    expect(tried).toEqual([
      "anthropic/claude-fable-5.2",
      "gpt-6.2-astra",
      "gpt-6.2-astra",
      "anthropic/claude-fable-5.2",
      "anthropic/claude-fable-5.2",
    ]);
    expect(next).toEqual([FABLE, ASTRA62]);
  });

  it("Ultra codes on Opus and hands a failing Opus's step to Sol, then Grok", async () => {
    // Arrange
    const tried: string[] = [];
    const provider = ultraProvider(
      services(tried, new Set(["anthropic/claude-opus-5.5", "gpt-6.1-sol"])),
    );

    // Act
    const answer = await ask(provider, "CODING");

    // Assert
    expect(tried.slice(0, 3)).toEqual([
      "anthropic/claude-opus-5.5",
      "gpt-6.1-sol",
      "grok-4.7",
    ]);
    expect(answer.text).toBe("from grok-4.7");
  });

  it("Ultra hands a planner's failure to the other planner", async () => {
    // Arrange
    const tried: string[] = [];
    const provider = ultraProvider(
      services(tried, new Set(["anthropic/claude-fable-5.2"])),
    );

    // Act
    const answer = await ask(provider, "THINKING");

    // Assert
    expect(tried.slice(0, 2)).toEqual([
      "anthropic/claude-fable-5.2",
      "gpt-6.2-astra",
    ]);
    expect(answer.text).toBe("from gpt-6.2-astra");
  });
});

describe("the picker", () => {
  const entry = (
    id: string,
    extra: Partial<PickerModel> = {},
  ): PickerModel => ({
    id,
    name: id.toUpperCase(),
    tier: "top",
    free: false,
    reasoning: false,
    contextLength: null,
    ...extra,
  });
  const ultra = entry("ultra", {
    name: "Ultra · Fable, Astra, Opus, Grok, Sol",
    mode: true,
    description: "Fable 5.2 und Astra 6.2 planen und prüfen",
  });
  const standard = entry("standard", { name: "Osirus Standard", mode: true });
  const models = [standard, ultra, entry("a"), entry("b", { tier: "fast" })];
  const shape = (groups: ReturnType<typeof groupModels>) =>
    groups.map((group) => [group.label, group.models.map((model) => model.id)]);

  it("shows Osirus Standard and the modes first, without a heading, above the recommended models", () => {
    // Act
    const groups = groupModels(models, "", {
      featured: ["standard", "ultra", "a"],
    });

    // Assert
    expect(shape(groups)).toEqual([
      ["", ["standard", "ultra"]],
      ["Empfohlen", ["a"]],
    ]);
  });

  it("keeps Osirus Standard and the modes first when every model is shown by class", () => {
    // Act
    const groups = groupModels(models, "", { showAll: true });

    // Assert
    expect(groups.map((group) => group.label)).toEqual(["", "Top", "Schnell"]);
    expect(groups[1]!.models.map((model) => model.id)).toEqual(["a"]);
  });

  it("lists nothing past Osirus Standard and the modes while no single model is featured", () => {
    // Arrange: Code's short list without own keys holds only its own choices
    const featured = ["standard", "ultra"];

    // Act
    const groups = groupModels(models, "", { featured });

    // Assert: the whole catalogue waits behind "all" or a search
    expect(shape(groups)).toEqual([["", ["standard", "ultra"]]]);
  });

  it("puts the person's own keys first, then the recommended models, then a choice from the full list", () => {
    // Arrange
    const own = entry("own", { own: true });
    const picked = entry("picked", { tier: "fast" });
    const all = [...models, own, picked];

    // Act
    const groups = groupModels(all, "", {
      featured: ["standard", "a", "own"],
      selected: "picked",
    });

    // Assert
    expect(shape(groups)).toEqual([
      ["", ["standard", "ultra"]],
      ["Deine Schlüssel", ["own"]],
      ["Empfohlen", ["a"]],
      ["Deine Wahl", ["picked"]],
    ]);
  });

  it("finds a mode by name", () => {
    // Act
    const groups = groupModels(models, "ultra", {});

    // Assert
    expect(groups).toEqual([{ label: "Treffer", models: [ultra] }]);
  });
});
