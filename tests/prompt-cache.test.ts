import { describe, expect, it } from "vitest";
import { callCostUsd, promptCacheSavedUsd } from "../src/lib/gateway/cost";
import {
  cachedInputFactor,
  cacheFriendlyMessages,
  wantsCacheBreakpoints,
  withCacheBreakpoints,
} from "../src/lib/gateway/prompt-cache";
import { planTier } from "../src/lib/gateway/routing";
import { normalizeGatewayUsage } from "../src/lib/gateway/stream";
import {
  isSharedAnswerPrompt,
  SAMPLE_ASK,
  SAMPLE_TASK,
} from "../src/lib/product/sample-prompts";

// Customer review 2026-12-01: a prompt and answer cache that takes most of
// the model cost off a conversation.

const history = [
  { role: "user" as const, content: "Erste Frage" },
  { role: "assistant" as const, content: "Erste Antwort" },
];

describe("cache-friendly prompt order", () => {
  it("keeps the system prompt and history as an identical prefix while the turn's material changes", () => {
    const one = cacheFriendlyMessages({
      system: "SYSTEM",
      history,
      context: [{ label: "material", text: "Quelle A" }],
      message: "Zweite Frage",
    });
    const two = cacheFriendlyMessages({
      system: "SYSTEM",
      history,
      context: [{ label: "material", text: "Quelle B (anders)" }],
      message: "Zweite Frage",
    });
    // Everything before the last message is byte-identical.
    expect(JSON.stringify(one.slice(0, -1))).toBe(
      JSON.stringify(two.slice(0, -1)),
    );
    expect(one[0]).toEqual({ role: "system", content: "SYSTEM" });
    expect(one.at(-1)).toEqual({
      role: "user",
      content: "<material>\nQuelle A\n</material>\n\nZweite Frage",
    });
  });

  it("sends the message alone when the turn has no material", () => {
    const messages = cacheFriendlyMessages({
      system: "S",
      history: [],
      context: [
        { label: "material", text: "" },
        { label: "werkzeug", text: "  \n" },
      ],
      message: "Hallo",
    });
    expect(messages).toEqual([
      { role: "system", content: "S" },
      { role: "user", content: "Hallo" },
    ]);
  });
});

describe("cache breakpoints", () => {
  it("marks the system prompt and the last earlier message for Anthropic and Gemini behind OpenRouter", () => {
    const messages = cacheFriendlyMessages({
      system: "SYSTEM",
      history,
      context: [],
      message: "Zweite Frage",
    });
    const marked = withCacheBreakpoints(
      "openrouter",
      "anthropic/claude-sonnet-5.5",
      messages,
    );
    expect(marked[0]?.content).toEqual([
      { type: "text", text: "SYSTEM", cache_control: { type: "ephemeral" } },
    ]);
    // The previous answer: the whole conversation so far is the cached prefix.
    expect(marked[2]?.content).toEqual([
      {
        type: "text",
        text: "Erste Antwort",
        cache_control: { type: "ephemeral" },
      },
    ]);
    // The new message stays plain; nothing else changes.
    expect(marked[1]).toEqual(messages[1]);
    expect(marked[3]).toEqual(messages[3]);
    expect(wantsCacheBreakpoints("openrouter", "google/gemini-3-pro")).toBe(
      true,
    );
  });

  it("leaves other providers' messages untouched (they cache prefixes themselves)", () => {
    const messages = cacheFriendlyMessages({
      system: "S",
      history,
      context: [],
      message: "x",
    });
    for (const [provider, model] of [
      ["openrouter", "openai/gpt-6"],
      ["openrouter", "deepseek/deepseek-v4"],
      ["nvidia", "nvidia/nemotron-3-ultra-550b-a55b"],
    ] as const)
      expect(withCacheBreakpoints(provider, model, messages)).toEqual(messages);
  });

  it("marks only the last text part of a message with an image", () => {
    const marked = withCacheBreakpoints(
      "openrouter",
      "anthropic/claude-opus-5.5",
      [
        {
          role: "system",
          content: [
            { type: "text", text: "a" },
            { type: "image_url", image_url: { url: "data:x" } },
            { type: "text", text: "b" },
          ],
        },
        { role: "user", content: "q" },
      ],
    );
    expect(marked[0]?.content).toEqual([
      { type: "text", text: "a" },
      { type: "image_url", image_url: { url: "data:x" } },
      { type: "text", text: "b", cache_control: { type: "ephemeral" } },
    ]);
  });
});

describe("cached input is charged at the cached rate", () => {
  const sonnet = {
    id: "anthropic/claude-sonnet-5.5",
    free: false,
    inputPerMillionUsd: 3,
    outputPerMillionUsd: 15,
  };

  it("reads cached tokens in every provider's shape", () => {
    expect(
      normalizeGatewayUsage({
        prompt_tokens: 10_000,
        completion_tokens: 100,
        prompt_tokens_details: { cached_tokens: 9_000 },
      }).cachedInputTokens,
    ).toBe(9_000);
    expect(
      normalizeGatewayUsage({
        input_tokens: 10_000,
        output_tokens: 100,
        cache_read_input_tokens: 8_000,
      }).cachedInputTokens,
    ).toBe(8_000);
    expect(
      normalizeGatewayUsage({
        prompt_tokens: 10_000,
        completion_tokens: 100,
        prompt_cache_hit_tokens: 7_000,
      }).cachedInputTokens,
    ).toBe(7_000);
    expect(
      normalizeGatewayUsage({ prompt_tokens: 5, completion_tokens: 1 })
        .cachedInputTokens,
    ).toBeUndefined();
  });

  it("takes about 90 % off the input of a long conversation read from cache", () => {
    const fresh = callCostUsd(sonnet, {
      inputTokens: 100_000,
      outputTokens: 0,
    });
    const cached = callCostUsd(sonnet, {
      inputTokens: 100_000,
      outputTokens: 0,
      cachedInputTokens: 100_000,
    });
    expect(fresh).toBeCloseTo(0.3, 6);
    expect(cached).toBeCloseTo(0.03, 6);
    expect(1 - cached / fresh).toBeCloseTo(0.9, 6);
  });

  it("trusts the provider's own cost figure, which carries the discount", () => {
    expect(
      callCostUsd(sonnet, {
        inputTokens: 100_000,
        cachedInputTokens: 90_000,
        costUsd: 0.0421,
      }),
    ).toBe(0.0421);
  });

  it("never counts more cached tokens than input tokens", () => {
    expect(
      callCostUsd(sonnet, {
        inputTokens: 1_000,
        outputTokens: 0,
        cachedInputTokens: 50_000,
      }),
    ).toBeCloseTo((1_000 * 3 * 0.1) / 1_000_000, 9);
  });

  it("uses a conservative rate for vendors it does not know", () => {
    expect(cachedInputFactor("anthropic/claude-fable-5.2")).toBe(0.1);
    expect(cachedInputFactor("openai/gpt-6")).toBe(0.1);
    expect(cachedInputFactor("google/gemini-3-pro")).toBe(0.25);
    expect(cachedInputFactor("someone/new-model")).toBe(0.5);
  });
});

describe("plans and shared answers", () => {
  it("answers paid plans on the top class; the free plan on what the message needs", () => {
    expect(planTier(false, "fast")).toBe("top");
    expect(planTier(false, "balanced")).toBe("top");
    expect(planTier(true, "fast")).toBe("fast");
    expect(planTier(true, "top")).toBe("top");
  });

  it("shares only Osirus' own sample prompts, exactly", () => {
    expect(isSharedAnswerPrompt(SAMPLE_ASK)).toBe(true);
    expect(isSharedAnswerPrompt(` ${SAMPLE_ASK}\n`)).toBe(true);
    expect(isSharedAnswerPrompt("Prüfe meinen Code auf Fehler")).toBe(true);
    // The research task depends on today's web; a changed prompt is the
    // person's own.
    expect(isSharedAnswerPrompt(SAMPLE_TASK)).toBe(false);
    expect(isSharedAnswerPrompt(`${SAMPLE_ASK} Mein Name ist Mia.`)).toBe(
      false,
    );
  });
});

describe("what the prompt cache saved", () => {
  it("is the cached input at the price it was not billed", () => {
    // 100k of 120k input tokens from Claude's cache at 3 $/M: 90 % off.
    expect(
      promptCacheSavedUsd(
        {
          free: false,
          inputPerMillionUsd: 3,
          id: "anthropic/claude-sonnet-5.5",
        },
        { inputTokens: 120_000, cachedInputTokens: 100_000 },
      ),
    ).toBeCloseTo(0.27, 6);
    expect(
      promptCacheSavedUsd(
        { free: true, inputPerMillionUsd: 0, id: "qwen/qwen3:free" },
        { inputTokens: 10, cachedInputTokens: 10 },
      ),
    ).toBe(0);
  });
});
