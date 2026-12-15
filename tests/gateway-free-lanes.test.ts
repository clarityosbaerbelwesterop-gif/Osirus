import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { familyRank, parseProviderModels } from "@/lib/gateway/models";
import { configuredProviders, providerById } from "@/lib/gateway/providers";

// Free allowances that allow serving an application's users (Groq,
// Cerebras): one key each, offered as free models unless the owner says the
// key is on a paid plan.

const KEYS = [
  "GROQ_API_KEY",
  "CEREBRAS_API_KEY",
  "OSIRUS_PAID_PROVIDERS",
] as const;
const saved: Partial<Record<(typeof KEYS)[number], string>> = {};

beforeEach(() => {
  for (const key of KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("free allowances as model services", () => {
  it("are offered only with a key", () => {
    expect(providerById("groq")).toBeNull();
    expect(providerById("cerebras")).toBeNull();
  });

  it("call the OpenAI-compatible endpoints of Groq and Cerebras, free per call", () => {
    process.env.GROQ_API_KEY = "gsk-test";
    process.env.CEREBRAS_API_KEY = "csk-test";
    const groq = providerById("groq");
    const cerebras = providerById("cerebras");
    expect(groq).toMatchObject({
      chatUrl: "https://api.groq.com/openai/v1/chat/completions",
      modelsUrl: "https://api.groq.com/openai/v1/models",
      keys: ["gsk-test"],
      freeByDefault: true,
    });
    expect(cerebras).toMatchObject({
      chatUrl: "https://api.cerebras.ai/v1/chat/completions",
      modelsUrl: "https://api.cerebras.ai/v1/models",
      freeByDefault: true,
    });
    expect(configuredProviders().map((provider) => provider.id)).toEqual(
      expect.arrayContaining(["groq", "cerebras"]),
    );
  });

  it("bill per call a key the owner put on a paid plan", () => {
    process.env.GROQ_API_KEY = "gsk-test";
    process.env.CEREBRAS_API_KEY = "csk-test";
    process.env.OSIRUS_PAID_PROVIDERS = " Groq ";
    expect(providerById("groq")?.freeByDefault).toBe(false);
    expect(providerById("cerebras")?.freeByDefault).toBe(true);
  });
});

describe("their model lists", () => {
  it("offer the chat models as free and leave out speech, guards and agent systems", () => {
    const models = parseProviderModels(
      { id: "groq", label: "Groq", freeByDefault: true },
      {
        object: "list",
        data: [
          { id: "moonshotai/kimi-k2-instruct-0905", object: "model" },
          { id: "openai/gpt-oss-120b", object: "model" },
          { id: "whisper-large-v3", object: "model" },
          { id: "playai-tts", object: "model" },
          { id: "meta-llama/llama-guard-4-12b", object: "model" },
          { id: "groq/compound", object: "model" },
        ],
      },
    );
    expect(models.map((model) => model.id)).toEqual([
      "moonshotai/kimi-k2-instruct-0905",
      "openai/gpt-oss-120b",
    ]);
    expect(models.every((model) => model.free)).toBe(true);
    expect(models[0].ref).toBe("groq:moonshotai/kimi-k2-instruct-0905");
  });

  it("rank Cerebras's Qwen 3 names like the Qwen 3 family", () => {
    expect(familyRank("qwen-3-235b-a22b-instruct-2507")).toBe(
      familyRank("qwen3-235b-a22b"),
    );
    expect(familyRank("qwen-30b-chat")).toBeGreaterThan(
      familyRank("qwen3-32b"),
    );
  });
});
