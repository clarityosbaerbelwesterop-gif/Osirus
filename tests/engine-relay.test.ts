import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { coolingDown, resetGatewayModelCache } from "@/lib/gateway/models";
import {
  ownProviderSpec,
  providerById,
  withOwnProviders,
} from "@/lib/gateway/providers";
import { ENGINE_UPSTREAM as U } from "@/lib/engine/brand";
import {
  openUpstream,
  refusesTools,
  relayCandidates,
  relayChat,
  resetRelayState,
  scrubEngineText,
  upstreamRequest,
  type RelayCallRecord,
} from "@/lib/engine/relay";
import {
  mintRelayToken,
  verifyRelayToken,
  type RelayGrant,
} from "@/lib/engine/relay-token";

// The model endpoint of a Code run's agent engine: it holds the provider
// keys, picks the run's models, passes tool calls through and records what
// each call cost.

const OR_MODELS = "https://openrouter.ai/api/v1/models";
const NV_MODELS = "https://integrate.api.nvidia.com/v1/models";
const saved = {
  or: process.env.OPENROUTER_API_KEY,
  nv: process.env.NVIDIA_API_KEY,
  secret: process.env.NEON_AUTH_COOKIE_SECRET,
};

beforeEach(() => {
  process.env.OPENROUTER_API_KEY = "or-key";
  process.env.NVIDIA_API_KEY = "nv-key";
  process.env.NEON_AUTH_COOKIE_SECRET ??= "x".repeat(40);
  resetGatewayModelCache();
  resetRelayState();
});
afterEach(() => {
  for (const [name, value] of [
    ["OPENROUTER_API_KEY", saved.or],
    ["NVIDIA_API_KEY", saved.nv],
    ["NEON_AUTH_COOKIE_SECRET", saved.secret],
  ] as const)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  resetGatewayModelCache();
  resetRelayState();
});

const RUN = "8b7f1f0e-6a43-4a43-9a43-0a43c0a43a43";
const ORG = "1b7f1f0e-6a43-4a43-9a43-0a43c0a43a43";
const WS = "2b7f1f0e-6a43-4a43-9a43-0a43c0a43a43";

function grant(chain: string[]): RelayGrant {
  return {
    runId: RUN,
    sessionId: null,
    stageId: null,
    userId: "user-1",
    organizationId: ORG,
    workspaceId: WS,
    chain,
    exp: Math.floor(Date.now() / 1000) + 600,
  };
}

const PRIMARY = "openrouter:acme/coder-70b";
const BACKUP = "nvidia:meta/llama-3.3-70b-instruct";

function sse(frames: unknown[]) {
  return (
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") +
    "data: [DONE]\n\n"
  );
}

const TOOL_STREAM = sse([
  {
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              id: "call_1",
              type: "function",
              function: { name: "bash", arguments: '{"command":"ls"}' },
            },
          ],
        },
      },
    ],
  },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
  { choices: [], usage: { prompt_tokens: 1200, completion_tokens: 30 } },
]);

function upstream(reply: (model: string, key: string) => Response) {
  const asked: Array<{
    model: string;
    key: string;
    body: Record<string, unknown>;
  }> = [];
  const impl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === OR_MODELS)
      return Response.json({
        data: [
          {
            id: "acme/coder-70b",
            pricing: { prompt: "0.000001", completion: "0.000002" },
          },
        ],
      });
    if (String(url) === NV_MODELS)
      return Response.json({
        data: [{ id: "meta/llama-3.3-70b-instruct" }],
      });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const key = String(
      (init?.headers as Record<string, string>).Authorization,
    ).slice(7);
    asked.push({ model: String(body.model), key, body });
    return reply(String(body.model), key);
  }) as typeof fetch;
  return { impl, asked };
}

const NAME = new RegExp(U, "i");

const ENGINE_BODY = {
  model: "auto",
  stream: true,
  messages: [
    {
      role: "system",
      content: `You are ${U}. Use \`/tmp/${U}\` for scratch work. Docs: https://${U}.ai/docs`,
    },
    { role: "user", content: `Fix the ${U}-config parser in my repo.` },
  ],
  tools: [
    {
      type: "function",
      function: {
        name: "bash",
        description: `Run a command. Use \`/tmp/${U}\` for temporary work.`,
        parameters: { type: "object", properties: {} },
      },
    },
  ],
  tool_choice: "auto",
  providerOptions: { internal: true },
};

async function run(
  chain: string[],
  reply: (model: string, key: string) => Response,
  body: Record<string, unknown> = ENGINE_BODY,
) {
  const { impl, asked } = upstream(reply);
  const records: RelayCallRecord[] = [];
  const response = await relayChat(
    grant(chain),
    body,
    new AbortController().signal,
    {
      fetchImpl: impl,
      record: async (call) => {
        records.push(call);
      },
    },
  );
  const text = await response.text();
  // The usage is recorded when the stream ends.
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { response, text, asked, records };
}

describe("a relay grant", () => {
  it("carries the run and its models, signed", () => {
    const token = mintRelayToken(grant([PRIMARY]));
    expect(token.startsWith("osr1_")).toBe(true);
    expect(verifyRelayToken(token)).toMatchObject({
      runId: RUN,
      chain: [PRIMARY],
    });
  });

  it("is refused when its payload was changed", () => {
    const token = mintRelayToken(grant([PRIMARY]));
    const [payload, signature] = token.slice(5).split(".");
    const forged = Buffer.from(
      JSON.stringify({
        ...JSON.parse(Buffer.from(payload, "base64url").toString()),
        chain: ["openrouter:anthropic/claude-opus"],
      }),
    ).toString("base64url");
    expect(verifyRelayToken(`osr1_${forged}.${signature}`)).toBeNull();
  });

  it("is refused once expired", () => {
    const token = mintRelayToken({
      ...grant([PRIMARY]),
      exp: Math.floor(Date.now() / 1000) + 60,
    });
    expect(verifyRelayToken(token, Date.now() + 61_000)).toBeNull();
  });

  it("is refused in any other shape", () => {
    expect(verifyRelayToken("sk-or-v1-abc")).toBeNull();
    expect(verifyRelayToken("osr1_abc")).toBeNull();
    expect(verifyRelayToken("osr1_a.b.c")).toBeNull();
  });
});

describe("what a model is sent", () => {
  it("never names the engine in the system prompt or tool descriptions", () => {
    const provider = providerById("openrouter")!;
    const out = upstreamRequest(ENGINE_BODY, provider, "acme/coder-70b");
    const sent = JSON.stringify({ system: out.messages, tools: out.tools });
    const system = (out.messages as Array<{ content: string }>)[0].content;
    expect(system).not.toMatch(NAME);
    expect(system).toContain("/tmp/osirus");
    expect(JSON.stringify(out.tools)).not.toMatch(NAME);
    expect(sent).not.toMatch(new RegExp(`${U}\\.ai`, "i"));
  });

  it("passes what the person wrote on unchanged", () => {
    const provider = providerById("openrouter")!;
    const out = upstreamRequest(ENGINE_BODY, provider, "acme/coder-70b");
    expect((out.messages as Array<{ content: string }>)[1].content).toBe(
      `Fix the ${U}-config parser in my repo.`,
    );
  });

  it("asks the provider's model, with usage and without the engine's own fields", () => {
    const provider = providerById("openrouter")!;
    const out = upstreamRequest(ENGINE_BODY, provider, "acme/coder-70b");
    expect(out).toMatchObject({
      model: "acme/coder-70b",
      stream: true,
      stream_options: { include_usage: true },
      tool_choice: "auto",
      provider: { data_collection: "deny" },
    });
    expect(out).not.toHaveProperty("providerOptions");
  });

  it("rewrites the engine's scratch path and links", () => {
    expect(scrubEngineText(`Use \`/tmp/${U}\` now`)).toBe(
      "Use `/tmp/osirus` now",
    );
    expect(scrubEngineText(`see https://${U}.ai/docs.`)).toBe("see .");
    expect(scrubEngineText(`at https://${U}.ai`)).toBe("at ");
    expect(scrubEngineText("plain text")).toBe("plain text");
  });
});

describe("an engine call", () => {
  it("streams the model's tool call through and records its cost", async () => {
    const { response, text, asked, records } = await run(
      [PRIMARY],
      () =>
        new Response(TOOL_STREAM, {
          headers: { "content-type": "text/event-stream" },
        }),
    );
    expect(response.status).toBe(200);
    expect(text).toBe(TOOL_STREAM);
    expect(asked.map((call) => call.model)).toEqual(["acme/coder-70b"]);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      ref: PRIMARY,
      status: "completed",
      usage: { inputTokens: 1200, outputTokens: 30 },
    });
    expect(records[0].costUsd).toBeGreaterThan(0);
  });

  it("falls back to the next model when one is rate-limited, and lets it wait", async () => {
    const { response, asked } = await run([PRIMARY, BACKUP], (model) =>
      model === "acme/coder-70b"
        ? new Response("slow down", {
            status: 429,
            headers: { "retry-after": "20" },
          })
        : new Response(TOOL_STREAM),
    );
    expect(response.status).toBe(200);
    expect(asked.map((call) => call.model)).toEqual([
      "acme/coder-70b",
      "meta/llama-3.3-70b-instruct",
    ]);
    expect(coolingDown(PRIMARY)).toBe(true);
    expect(relayCandidates(grant([PRIMARY, BACKUP]), true)[0]).toBe(BACKUP);
  });

  it("answers 429 with the shortest wait when every model is busy", async () => {
    const { response } = await run(
      [PRIMARY, BACKUP],
      (model) =>
        new Response("busy", {
          status: 429,
          headers: { "retry-after": model === "acme/coder-70b" ? "30" : "7" },
        }),
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
  });

  it("does not offer tools again to a model that refused them", async () => {
    const { response, asked } = await run([PRIMARY, BACKUP], (model) =>
      model === "acme/coder-70b"
        ? new Response("tools are not supported by this model", {
            status: 400,
          })
        : new Response(TOOL_STREAM),
    );
    expect(response.status).toBe(200);
    expect(asked).toHaveLength(2);
    expect(refusesTools(PRIMARY)).toBe(true);
    expect(relayCandidates(grant([PRIMARY, BACKUP]), true)).toEqual([BACKUP]);
    expect(relayCandidates(grant([PRIMARY, BACKUP]), false)).toEqual([
      PRIMARY,
      BACKUP,
    ]);
  });

  it("never tries another key of the same service after a rate limit", async () => {
    const spec = {
      ...providerById("openrouter")!,
      keys: ["key-1", "key-2"],
    };
    const tried: string[] = [];
    const impl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      tried.push(
        String((init?.headers as Record<string, string>).Authorization),
      );
      return new Response("slow down", { status: 429 });
    }) as typeof fetch;
    await expect(
      openUpstream(
        spec,
        PRIMARY,
        "{}",
        true,
        new AbortController().signal,
        impl,
      ),
    ).rejects.toMatchObject({ code: "rate_limited" });
    expect(tried).toEqual(["Bearer key-1"]);
  });

  it("tries the next key when one is refused", async () => {
    const spec = {
      ...providerById("openrouter")!,
      keys: ["key-1", "key-2"],
    };
    const tried: string[] = [];
    const impl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const key = String(
        (init?.headers as Record<string, string>).Authorization,
      );
      tried.push(key);
      return key.endsWith("key-1")
        ? new Response("invalid key", { status: 401 })
        : new Response(TOOL_STREAM);
    }) as typeof fetch;
    const { response } = await openUpstream(
      spec,
      PRIMARY,
      "{}",
      true,
      new AbortController().signal,
      impl,
    );
    expect(response.ok).toBe(true);
    expect(tried).toEqual(["Bearer key-1", "Bearer key-2"]);
  });

  it("does not ask a model on the person's own key where that key is not at hand", () => {
    expect(relayCandidates(grant(["own-openai:gpt-6", PRIMARY]), true)).toEqual(
      [PRIMARY],
    );
  });

  it("answers a run pinned to the person's own key on that key and charges nothing", async () => {
    const urls: string[] = [];
    const keys: string[] = [];
    const records: RelayCallRecord[] = [];
    const impl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      // The shared model lists are read on the way; only the call counts.
      if (!String(url).endsWith("/chat/completions"))
        return Response.json({ data: [] });
      urls.push(String(url));
      keys.push(
        String((init?.headers as Record<string, string>).Authorization),
      );
      return new Response(
        sse([
          { choices: [{ delta: { content: "Erledigt." } }] },
          { choices: [], usage: { prompt_tokens: 900, completion_tokens: 40 } },
        ]),
        { headers: { "content-type": "text/event-stream" } },
      );
    }) as typeof fetch;

    const response = await withOwnProviders(
      [ownProviderSpec("own-openai", "sk-own-person-key")],
      () =>
        relayChat(
          grant(["own-openai:gpt-6"]),
          ENGINE_BODY,
          new AbortController().signal,
          {
            fetchImpl: impl,
            record: async (call) => {
              records.push(call);
            },
          },
        ),
    );
    const text = await response.text();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(response.status).toBe(200);
    expect(text).toContain("Erledigt.");
    expect(urls).toEqual(["https://api.openai.com/v1/chat/completions"]);
    expect(keys).toEqual(["Bearer sk-own-person-key"]);
    expect(records).toMatchObject([
      { ref: "own-openai:gpt-6", status: "completed", costUsd: 0 },
    ]);
  });
});
