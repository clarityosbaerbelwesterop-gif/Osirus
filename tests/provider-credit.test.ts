import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Owner's decision 2026-12-02: customers' payments fund the providers'
// credit, at most 60 % of net revenue, and Osirus caches more. These tests
// cover the live OpenRouter balance (paid models on after a top-up, off
// when it is empty), the hour-long prompt cache for chat, question
// normalization for the answer cache, and the web search cache.

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({
  queryAs: async () => [],
  querySystem: async () => [],
}));

const {
  CREDITS_URL,
  daysOfCreditLeft,
  knownOpenRouterFunding,
  openRouterCredit,
} = await import("@/lib/gateway/provider-credit");
const { listGatewayModels, resetGatewayModelCache } =
  await import("@/lib/gateway/models");
const { completeGateway } = await import("@/lib/gateway/stream");
const { resetLongCache, withCacheBreakpoints } =
  await import("@/lib/gateway/prompt-cache");
const { answerCacheKey, normalizeQuestion } =
  await import("@/lib/gateway/cache");
const { cachedSearchWeb, resetSearchCache } =
  await import("@/lib/gateway/material");

const KEYS = [
  "OPENROUTER_API_KEY",
  "OPENROUTER_BASE_URL",
  "NVIDIA_API_KEY",
  "OSIRUS_UNFUNDED_PROVIDERS",
];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  resetGatewayModelCache();
  resetLongCache();
  resetSearchCache();
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

const MODELS = {
  data: [
    {
      id: "anthropic/claude-sonnet-5.5",
      pricing: { prompt: "0.000003", completion: "0.000015" },
    },
    {
      id: "qwen/qwen3-235b-a22b:free",
      pricing: { prompt: "0", completion: "0" },
    },
  ],
};

function openRouter(credits: () => Response) {
  const urls: string[] = [];
  const impl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url === CREDITS_URL) return credits();
    return Response.json(MODELS);
  }) as typeof fetch;
  return { impl, urls };
}

const balance = (total: number, used: number) => () =>
  Response.json({ data: { total_credits: total, total_usage: used } });

describe("the OpenRouter balance", () => {
  it("is read once per ten minutes and turns paid models on after a top-up", async () => {
    process.env.OPENROUTER_API_KEY = "or-key";
    // The runtime sync measured no credit before the top-up.
    process.env.OSIRUS_UNFUNDED_PROVIDERS = "openrouter";
    const { impl, urls } = openRouter(balance(25, 5));
    const listed = await listGatewayModels({ fetchImpl: impl, now: 1_000 });
    expect(listed.models.map((model) => model.ref)).toContain(
      "openrouter:anthropic/claude-sonnet-5.5",
    );
    expect(knownOpenRouterFunding(1_000)).toBe(true);
    const credit = await openRouterCredit(impl, 60_000);
    expect(credit).toMatchObject({ remainingUsd: 20, totalUsd: 25 });
    expect(urls.filter((url) => url === CREDITS_URL)).toHaveLength(1);
  });

  it("takes paid models off when it is used up, free ones stay", async () => {
    process.env.OPENROUTER_API_KEY = "or-key";
    const { impl } = openRouter(balance(10, 9.8));
    const listed = await listGatewayModels({ fetchImpl: impl, now: 1_000 });
    expect(listed.models.map((model) => model.ref)).toEqual([
      "openrouter:qwen/qwen3-235b-a22b:free",
    ]);
  });

  it("changes nothing when it cannot be read: the sync's flag decides", async () => {
    process.env.OPENROUTER_API_KEY = "or-key";
    process.env.OSIRUS_UNFUNDED_PROVIDERS = "openrouter";
    const { impl, urls } = openRouter(
      () => new Response("forbidden", { status: 403 }),
    );
    const listed = await listGatewayModels({ fetchImpl: impl, now: 1_000 });
    expect(listed.models.map((model) => model.ref)).toEqual([
      "openrouter:qwen/qwen3-235b-a22b:free",
    ]);
    expect(knownOpenRouterFunding(1_000)).toBeNull();
    // A refusal is not asked again for ten minutes.
    await openRouterCredit(impl, 5 * 60_000);
    expect(urls.filter((url) => url === CREDITS_URL)).toHaveLength(1);
  });

  it("keeps the last good reading through a failed refresh, for half an hour", async () => {
    process.env.OPENROUTER_API_KEY = "or-key";
    let up = true;
    const { impl } = openRouter(() =>
      up
        ? Response.json({ data: { total_credits: 30, total_usage: 10 } })
        : new Response("bad gateway", { status: 502 }),
    );
    expect(await openRouterCredit(impl, 0)).toMatchObject({
      remainingUsd: 20,
    });
    up = false;
    // Ten minutes on: a new read fails, the last one still decides.
    expect(await openRouterCredit(impl, 11 * 60_000)).toMatchObject({
      remainingUsd: 20,
    });
    expect(knownOpenRouterFunding(11 * 60_000)).toBe(true);
    expect(knownOpenRouterFunding(31 * 60_000)).toBeNull();
  });

  it("is not read for a gateway other than openrouter.ai", async () => {
    process.env.OPENROUTER_API_KEY = "or-key";
    process.env.OPENROUTER_BASE_URL = "https://proxy.example.com/v1";
    const { impl, urls } = openRouter(balance(25, 5));
    expect(await openRouterCredit(impl, 1_000)).toBeNull();
    expect(urls).toHaveLength(0);
  });

  it("lasts as many days as last week's spend allows", () => {
    expect(daysOfCreditLeft(14, 7)).toBe(14);
    expect(daysOfCreditLeft(14, 0)).toBeNull();
  });
});

describe("the hour-long prompt cache", () => {
  const messages = [
    { role: "system" as const, content: "System" },
    { role: "user" as const, content: "Frage 1" },
    { role: "assistant" as const, content: "Antwort 1" },
    { role: "user" as const, content: "Frage 2" },
  ];

  it("is asked for Anthropic's models only, at both breakpoints", () => {
    const claude = withCacheBreakpoints(
      "openrouter",
      "anthropic/claude-sonnet-5.5",
      messages,
      { ttl: "1h" },
    );
    expect(JSON.stringify(claude)).toContain('"ttl":"1h"');
    expect(JSON.stringify(claude).match(/"ttl"/g)).toHaveLength(2);
    const gemini = withCacheBreakpoints(
      "openrouter",
      "google/gemini-3.1-pro",
      messages,
      { ttl: "1h" },
    );
    expect(JSON.stringify(gemini)).toContain("cache_control");
    expect(JSON.stringify(gemini)).not.toContain("ttl");
    // Without the option (a run's tool loop): the five-minute default.
    expect(
      JSON.stringify(
        withCacheBreakpoints(
          "openrouter",
          "anthropic/claude-sonnet-5.5",
          messages,
        ),
      ),
    ).not.toContain("ttl");
  });

  it("is dropped, and not asked for again here, when a provider refuses it", async () => {
    process.env.OPENROUTER_API_KEY = "or-key";
    const bodies: string[] = [];
    const impl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      if (bodies.length === 1)
        return new Response('{"error":"cache_control.ttl: Extra inputs"}', {
          status: 400,
        });
      return new Response(
        'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    }) as typeof fetch;
    const result = await completeGateway({
      ref: "openrouter:anthropic/claude-sonnet-5.5",
      messages,
      fetchImpl: impl,
      promptCacheTtl: "1h",
    });
    expect(result.text).toBe("ok");
    expect(bodies[0]).toContain('"ttl":"1h"');
    expect(bodies[1]).not.toContain("ttl");
    expect(bodies[1]).toContain("cache_control");
    // The next chat call on this instance asks without the hour.
    expect(
      JSON.stringify(
        withCacheBreakpoints(
          "openrouter",
          "anthropic/claude-sonnet-5.5",
          messages,
          { ttl: "1h" },
        ),
      ),
    ).not.toContain("ttl");
  });
});

describe("a refused hour-long cache, whatever the provider says", () => {
  it("is asked again without the hour, and left off once that answers", async () => {
    process.env.OPENROUTER_API_KEY = "or-key";
    const bodies: string[] = [];
    const impl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      if (bodies.length === 1)
        return new Response('{"error":{"message":"Invalid request"}}', {
          status: 400,
        });
      return new Response(
        'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    }) as typeof fetch;
    const result = await completeGateway({
      ref: "openrouter:anthropic/claude-sonnet-5.5",
      messages: [
        { role: "system", content: "System" },
        { role: "user", content: "Frage" },
      ],
      fetchImpl: impl,
      promptCacheTtl: "1h",
    });
    expect(result.text).toBe("ok");
    expect(bodies[0]).toContain('"ttl":"1h"');
    expect(bodies[1]).not.toContain("ttl");
  });

  it("stays on when the call without it is refused too (another cause)", async () => {
    process.env.OPENROUTER_API_KEY = "or-key";
    const impl = (async () =>
      new Response('{"error":{"message":"prompt is too long"}}', {
        status: 400,
      })) as typeof fetch;
    await expect(
      completeGateway({
        ref: "openrouter:anthropic/claude-sonnet-5.5",
        messages: [
          { role: "system", content: "System" },
          { role: "user", content: "Frage" },
        ],
        fetchImpl: impl,
        promptCacheTtl: "1h",
      }),
    ).rejects.toThrow();
    expect(
      JSON.stringify(
        withCacheBreakpoints(
          "openrouter",
          "anthropic/claude-sonnet-5.5",
          [
            { role: "system", content: "System" },
            { role: "user", content: "Frage" },
          ],
          { ttl: "1h" },
        ),
      ),
    ).toContain('"ttl":"1h"');
  });
});

describe("the same question asked again", () => {
  it("is recognised despite spacing, the first letter and the closing mark", () => {
    expect(normalizeQuestion("  Was ist   RLS? ")).toBe("was ist RLS");
    expect(normalizeQuestion("was ist RLS")).toBe("was ist RLS");
    expect(normalizeQuestion("Was ist RLS?!")).toBe("was ist RLS");
    const key = (text: string) =>
      answerCacheKey({
        scope: "w1",
        ref: "openrouter:anthropic/claude-sonnet-5.5",
        messages: [
          { role: "system", content: "System" },
          { role: "user", content: text },
        ],
      });
    expect(key("Was ist RLS?")).toBe(key("was ist  RLS"));
    expect(key("Was ist RLS?")).not.toBe(key("Was ist CSP?"));
  });

  it("keeps text with several lines (code, lists) exact", () => {
    const code = "Fix this:\n  if x:\n    return 1\n";
    expect(normalizeQuestion(code)).toBe("Fix this:\n  if x:\n    return 1");
    expect(normalizeQuestion("Fix this:\nif x:\n    return 1")).not.toBe(
      normalizeQuestion(code),
    );
  });

  it("keeps the conversation before the question exact", () => {
    const key = (history: string) =>
      answerCacheKey({
        scope: "w1",
        ref: "r",
        messages: [
          { role: "user", content: history },
          { role: "assistant", content: "A" },
          { role: "user", content: "Und dann?" },
        ],
      });
    expect(key("Frage")).not.toBe(key("frage"));
  });
});

describe("web search results", () => {
  type Docs = Awaited<ReturnType<typeof cachedSearchWeb>>;
  const docs: Docs = [
    {
      title: "RLS",
      url: "https://example.com/rls",
      text: "Row level security",
    },
  ];

  it("are reused for the same question within the hour", async () => {
    const search = vi.fn(async (): Promise<Docs> => docs);
    const signal = new AbortController().signal;
    await cachedSearchWeb("Was ist RLS?", signal, search, 0);
    await cachedSearchWeb("was ist RLS", signal, search, 30 * 60_000);
    expect(search).toHaveBeenCalledTimes(1);
    await cachedSearchWeb("Was ist RLS?", signal, search, 61 * 60_000);
    expect(search).toHaveBeenCalledTimes(2);
  });

  it("are kept ten minutes for news, and not at all when nothing was found", async () => {
    const signal = new AbortController().signal;
    const news = vi.fn(async (): Promise<Docs> => docs);
    await cachedSearchWeb("Aktuelle Nachrichten zu Osirus", signal, news, 0);
    await cachedSearchWeb(
      "Aktuelle Nachrichten zu Osirus",
      signal,
      news,
      11 * 60_000,
    );
    expect(news).toHaveBeenCalledTimes(2);
    const empty = vi.fn(async (): Promise<Docs> => []);
    await cachedSearchWeb("Gibt es nicht", signal, empty, 0);
    await cachedSearchWeb("Gibt es nicht", signal, empty, 1_000);
    expect(empty).toHaveBeenCalledTimes(2);
  });
});
