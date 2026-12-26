import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  familyRank,
  noteModelResult,
  resetGatewayModelCache,
  verifiedBackup,
  verifiedLead,
  verifiedTopModels,
  type GatewayModel,
} from "@/lib/gateway/models";
import {
  botTier,
  botTierFor,
  botWantsCoding,
  candidatesFor,
  classifyDifficulty,
  higherTier,
  PROVIDER_WIDE_CODES,
  capsEachModel,
  failsWholeService,
  patienceFor,
  tierOf,
  wantsReasoning,
} from "@/lib/gateway/routing";

function model(id: string, rank: number, extra: Partial<GatewayModel> = {}) {
  return {
    ref: `openrouter:${id}`,
    provider: "openrouter",
    providerLabel: "OpenRouter",
    id,
    name: id,
    vendor: "x",
    free: false,
    reasoning: false,
    contextLength: null,
    inputPerMillionUsd: 1,
    outputPerMillionUsd: 2,
    rank,
    ...extra,
  } as GatewayModel;
}

const MODELS = [
  model("openai/gpt-5", 12),
  model("anthropic/claude-sonnet-4.5", 10),
  model("deepseek/deepseek-r1", 20, { reasoning: true }),
  model("qwen/qwen3-coder", 22),
  model("meta-llama/llama-3.3-70b-instruct", 34),
  model("mistralai/mistral-medium", 36),
  model("google/gemini-2.5-flash", 32),
  model("openai/gpt-5-mini", 16),
];

describe("model classes", () => {
  it("puts small models in fast, frontier families in top, the rest in balanced", () => {
    expect(tierOf(model("google/gemini-2.5-flash", 32))).toBe("fast");
    expect(tierOf(model("openai/gpt-5-mini", 16))).toBe("fast");
    expect(tierOf(model("meta-llama/llama-3.1-8b-instruct", 50))).toBe("fast");
    expect(tierOf(model("openai/gpt-5", 12))).toBe("top");
    expect(tierOf(model("meta-llama/llama-3.3-70b-instruct", 34))).toBe(
      "balanced",
    );
  });

  it("only moves a thread up", () => {
    expect(higherTier("balanced", "fast")).toBe("balanced");
    expect(higherTier("fast", "top")).toBe("top");
  });
});

describe("difficulty", () => {
  it("answers greetings fast and hard, long work with the top class", () => {
    expect(classifyDifficulty({ message: "Hallo!" }).tier).toBe("fast");
    expect(classifyDifficulty({ message: "Danke" }).tier).toBe("fast");
    expect(
      classifyDifficulty({ message: "Was ist die Hauptstadt von Frankreich?" })
        .tier,
    ).toBe("fast");
    expect(
      classifyDifficulty({
        message:
          "Schreib mir bitte eine kurze, freundliche Antwort auf die Einladung zum Abendessen am Freitag.",
      }).tier,
    ).toBe("balanced");
    expect(
      classifyDifficulty({
        message:
          "Analysiere die Architektur unserer Datenbank-Migration und bewerte Sicherheit und Performance.",
      }).tier,
    ).toBe("top");
    expect(
      classifyDifficulty({ message: "x".repeat(2000) + " function a() {}" })
        .tier,
    ).toBe("top");
  });

  it("weighs a long thread and attachments", () => {
    const base = { message: "Und wie geht das in Python genau?" };
    expect(classifyDifficulty(base).score).toBeLessThan(
      classifyDifficulty({ ...base, historyChars: 9000, attachments: 1 }).score,
    );
  });

  it("sends proofs and maths to a thinking model first", () => {
    expect(wantsReasoning("Beweise, dass die Gleichung keine Lösung hat")).toBe(
      true,
    );
    expect(wantsReasoning("Schreib ein Gedicht")).toBe(false);
  });
});

describe("bots", () => {
  it("gives expert roles the top class", () => {
    expect(
      botTier({ name: "Ada", system_prompt: "Rolle: Software Engineer." }),
    ).toBe("top");
    expect(botTier({ name: "Database Manufactor" })).toBe("top");
    expect(botTier({ name: "Rechtsberater", system_prompt: "Jurist" })).toBe(
      "top",
    );
    // Every bot at least the everyday class (owner's request 2026-11-30).
    expect(botTier({ name: "Übersetzer" })).toBe("balanced");
    expect(botTier({ name: "Mia", system_prompt: "Sei freundlich." })).toBe(
      "balanced",
    );
  });

  it("moves a bot up a class for a message harder than its role", () => {
    const helper = { name: "Mia", system_prompt: "Sei freundlich." };
    expect(botTierFor(helper, { message: "Hallo" })).toBe("balanced");
    expect(
      botTierFor(helper, {
        message:
          "Vergleiche die Architektur von drei Datenbanken für unsere Migration und beweise, welche bei 10 Mio. Zeilen am besten skaliert.",
      }),
    ).toBe("top");
    // An expert stays on top for a greeting.
    expect(botTierFor({ name: "Jurist" }, { message: "Hallo" })).toBe("top");
  });

  it("prefers coding models for engineering bots", () => {
    expect(botWantsCoding({ name: "Software Engineer" })).toBe(true);
    const [first] = candidatesFor(MODELS, "top", { coding: true });
    expect(first.id).toMatch(/claude|gpt-5|qwen3-coder/);
  });
});

describe("candidates", () => {
  it("orders the class first, then the stronger, then the weaker", () => {
    const top = candidatesFor(MODELS, "top").map((m) => tierOf(m));
    expect(top[0]).toBe("top");
    expect(top.at(-1)).toBe("fast");
    const fast = candidatesFor(MODELS, "fast").map((m) => tierOf(m));
    expect(fast[0]).toBe("fast");
  });

  it("keeps thinking models out of front unless asked", () => {
    const plain = candidatesFor(MODELS, "top");
    expect(plain[0].reasoning).toBe(false);
    const thinking = candidatesFor(MODELS, "top", { reasoning: true });
    expect(thinking[0].reasoning).toBe(true);
  });

  it("is deterministic, so a bot keeps one model", () => {
    const a = candidatesFor(MODELS, "top", { coding: true })[0].ref;
    const b = candidatesFor([...MODELS].reverse(), "top", { coding: true })[0]
      .ref;
    expect(a).toBe(b);
  });
});

describe("frontier families", () => {
  it("puts Nemotron Ultra in the top class, other Nemotrons below", () => {
    expect(familyRank("nvidia/nemotron-3-ultra-550b-a55b:free")).toBeLessThan(
      30,
    );
    expect(
      tierOf({
        id: "nvidia/nemotron-3-ultra-550b-a55b:free",
        rank: familyRank("nvidia/nemotron-3-ultra-550b-a55b:free"),
      }),
    ).toBe("top");
    expect(familyRank("nvidia/llama-3.1-nemotron-ultra-253b-v1")).toBeLessThan(
      30,
    );
    expect(
      familyRank("nvidia/nemotron-3.5-lightning:free"),
    ).toBeGreaterThanOrEqual(30);
  });
});

describe("measured models lead", () => {
  afterEach(() => {
    delete process.env.OSIRUS_VERIFIED_TOP_MODELS;
    resetGatewayModelCache();
  });

  it("puts lead models first, once, and keeps the limit", () => {
    const lead = MODELS.filter((m) => tierOf(m) === "balanced").slice(0, 1);
    const list = candidatesFor(MODELS, "top", { lead, limit: 3 });
    expect(list[0].ref).toBe(lead[0].ref);
    expect(list).toHaveLength(3);
    expect(new Set(list.map((m) => m.ref)).size).toBe(3);
  });

  it("leads the top class with the probed top models, in probe order", () => {
    const top = MODELS.filter((m) => tierOf(m) === "top");
    const [a, b] = [top.at(-1)!, top[0]];
    process.env.OSIRUS_VERIFIED_TOP_MODELS = `${a.ref}, openrouter:gone/model ,${b.ref}`;
    expect(verifiedTopModels(MODELS).map((m) => m.ref)).toEqual([a.ref, b.ref]);
    expect(verifiedLead(MODELS, "top").map((m) => m.ref)).toEqual([
      a.ref,
      b.ref,
    ]);
    expect(
      candidatesFor(MODELS, "top", { lead: verifiedLead(MODELS, "top") })[0]
        .ref,
    ).toBe(a.ref);
  });

  it("drops a probed model that failed since, and non-thinkers for proofs", () => {
    const top = MODELS.filter((m) => tierOf(m) === "top");
    process.env.OSIRUS_VERIFIED_TOP_MODELS = top.map((m) => m.ref).join(",");
    noteModelResult(top[0].ref, { ok: false, firstTokenMs: 0 });
    expect(verifiedLead(MODELS, "top").map((m) => m.ref)).not.toContain(
      top[0].ref,
    );
    expect(
      verifiedLead(MODELS, "top", { reasoning: true }).every(
        (m) => m.reasoning,
      ),
    ).toBe(true);
  });
  it("backs every class with the measured models, ahead of unmeasured ones", () => {
    const fast = MODELS.filter((m) => tierOf(m) === "fast");
    const measured = MODELS.find((m) => tierOf(m) === "top")!;
    process.env.OSIRUS_VERIFIED_TOP_MODELS = measured.ref;
    expect(verifiedBackup(MODELS).map((m) => m.ref)).toEqual([measured.ref]);
    const chain = candidatesFor(MODELS, "fast", {
      lead: [fast[0], ...verifiedBackup(MODELS)],
      limit: 3,
    });
    expect(chain.map((m) => m.ref).slice(0, 2)).toEqual([
      fast[0].ref,
      measured.ref,
    ]);
  });
});

describe("a paid plan answers on its paid top models", () => {
  // Production 2026-12-25: UnoRouter's paid top models answered, while two
  // free models measured on 2026-12-07 still led every paid answer.
  const uno = (id: string, rank: number, free = false) =>
    model(id, rank, { ref: `unorouter:${id}`, provider: "unorouter", free });
  const SONNET = uno("claude-sonnet-5-6", 10);
  const SOL = uno("gpt-6.1-sol", 12);
  const LUNA = uno("gpt-5.6-luna", 30);
  const GROK = uno("grok-4.7", 17);
  const FREE_GPT = uno("gpt-6:free", 12, true);
  const NEMOTRON = model("nvidia/nemotron-3-ultra-550b-a55b", 26, {
    ref: "nvidia:nvidia/nemotron-3-ultra-550b-a55b",
    provider: "nvidia",
    free: true,
  });
  const LISTED = [FREE_GPT, NEMOTRON, GROK, LUNA, SOL, SONNET];
  /** What the free plan may use of the same list. */
  const FREE_PLAN = [FREE_GPT, NEMOTRON, GROK, LUNA];

  beforeEach(() => {
    process.env.OSIRUS_VERIFIED_TOP_MODELS = `${FREE_GPT.ref},${NEMOTRON.ref}`;
  });
  afterEach(() => {
    delete process.env.OSIRUS_VERIFIED_TOP_MODELS;
    resetGatewayModelCache();
  });

  it("before the free ones the runtime sync measured, which stay behind them", () => {
    expect(verifiedLead(LISTED, "top").map((m) => m.ref)).toEqual([
      SONNET.ref,
      SOL.ref,
      GROK.ref,
      FREE_GPT.ref,
      NEMOTRON.ref,
    ]);
    expect(verifiedLead(LISTED, "fast")[0].ref).toBe(LUNA.ref);
  });

  it("while the free plan keeps the free ones first", () => {
    expect(verifiedLead(FREE_PLAN, "top").map((m) => m.ref)).toEqual([
      FREE_GPT.ref,
      NEMOTRON.ref,
    ]);
    expect(verifiedLead(FREE_PLAN, "fast")).toEqual([]);
  });

  it("and the free plan's small paid model answers next, never the paid plans' ones", () => {
    // Production journey 2026-12-25: 72 s for a file question.
    expect(verifiedBackup(FREE_PLAN).map((m) => m.ref)).toEqual([
      LUNA.ref,
      FREE_GPT.ref,
      NEMOTRON.ref,
    ]);
    expect(verifiedBackup(LISTED)[0].ref).toBe(SONNET.ref);
  });

  it("and steps back from one that just failed", () => {
    noteModelResult(SONNET.ref, { ok: false, firstTokenMs: 0 });
    expect(verifiedLead(LISTED, "top")[0].ref).toBe(SOL.ref);
  });
});

describe("one service cannot use up the chain", () => {
  // Live 2026-10-26: three free models of one rate-limited key led the chain,
  // the fourth hung, and a new account's first "Hallo" got no answer.
  const limited = ["a-4b:free", "b-3b:free", "c-1b:free"].map((id, i) =>
    model(id, 40 + i, {
      ref: `unorouter:${id}`,
      provider: "unorouter",
      free: true,
    }),
  );
  const other = model("nvidia/nemotron-3-ultra-550b-a55b:free", 25, {
    free: true,
  });

  it("takes at most perProvider models from one service", () => {
    const chain = candidatesFor([...limited, other], "fast", {
      lead: limited,
      limit: 4,
      perProvider: 2,
    });
    expect(chain.map((m) => m.provider)).toEqual([
      "unorouter",
      "unorouter",
      "openrouter",
    ]);
    // Without the option nothing changes.
    expect(candidatesFor([...limited, other], "fast")).toHaveLength(4);
  });

  it("treats limits, missing credit and refused keys as service-wide", () => {
    for (const code of [
      "rate_limited",
      "insufficient_credit",
      "credential_rejected",
      "provider_not_configured",
    ])
      expect(PROVIDER_WIDE_CODES.has(code)).toBe(true);
    expect(PROVIDER_WIDE_CODES.has("timeout")).toBe(false);
    expect(PROVIDER_WIDE_CODES.has("model_not_configured")).toBe(false);
  });
});

describe("which failures leave a whole service", () => {
  it("keeps a UnoRouter free model's rate limit to that model", () => {
    expect(capsEachModel("unorouter:gpt-6:free")).toBe(true);
    expect(failsWholeService("rate_limited", "unorouter:gpt-6:free")).toBe(
      false,
    );
  });

  it("lets a rate limit of any other model fail its service", () => {
    expect(capsEachModel("unorouter:gpt-5.5")).toBe(false);
    expect(failsWholeService("rate_limited", "unorouter:gpt-5.5")).toBe(true);
    expect(
      failsWholeService("rate_limited", "nvidia:nvidia/nemotron-3-ultra"),
    ).toBe(true);
    expect(
      failsWholeService("rate_limited", "openrouter:acme/gratis-70b:free"),
    ).toBe(true);
  });

  it("lets a refused key fail the service, free model or not", () => {
    expect(
      failsWholeService("credential_rejected", "unorouter:gpt-6:free"),
    ).toBe(true);
    expect(failsWholeService("timeout", "unorouter:gpt-6:free")).toBe(false);
  });
});

describe("missing credit", () => {
  it("on UnoRouter leaves the service's other models, whose free ones still answer", () => {
    for (const ref of ["unorouter:gpt-6:free", "unorouter:gpt-5.6-luna"])
      expect(failsWholeService("insufficient_credit", ref)).toBe(false);
  });

  it("ends a service whose models share one account", () => {
    for (const ref of [
      "openrouter:acme/gratis-70b:free",
      "openrouter:openai/gpt-5-mini",
    ])
      expect(failsWholeService("insufficient_credit", ref)).toBe(true);
  });
});

describe("how long an answer waits for a first word", () => {
  const free = { free: true, reasoning: true };
  const paid = { free: false, reasoning: false };

  it("is a moment for a free model with a paid one behind it", () => {
    expect(patienceFor(free, [free, paid])).toBe(6_000);
  });

  it("is the model's own time when only its like come next", () => {
    expect(patienceFor(free, [free])).toBe(20_000);
    expect(patienceFor(paid, [free])).toBe(12_000);
    expect(patienceFor({ free: false, reasoning: true }, [paid])).toBe(20_000);
  });

  it("is what is left for the last one", () => {
    expect(patienceFor(free, [])).toBe(45_000);
  });
});

describe("a model inside its rate-limit wait", () => {
  it("is asked after the ready models of every class", () => {
    const waiting = new Set(["openrouter:openai/gpt-5-mini"]);
    const order = candidatesFor(MODELS, "fast", {
      waiting: (ref) => waiting.has(ref),
    }).map((m) => m.id);
    expect(order.at(-1)).toBe("openai/gpt-5-mini");
    expect(order[0]).toBe("google/gemini-2.5-flash");
  });

  it("does not take a slot from a ready model of its service", () => {
    const order = candidatesFor(MODELS, "top", {
      perProvider: 2,
      waiting: (ref) => ref === "openrouter:anthropic/claude-sonnet-4.5",
    }).map((m) => m.id);
    expect(order).toHaveLength(2);
    expect(order).not.toContain("anthropic/claude-sonnet-4.5");
  });
});
