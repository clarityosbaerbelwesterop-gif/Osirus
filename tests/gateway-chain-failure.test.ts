import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hideModel,
  listGatewayModels,
  resetGatewayModelCache,
} from "@/lib/gateway/models";
import { GatewayProvider } from "@/lib/gateway/provider";
import { providerRefusalOf } from "@/lib/models/provider";

// Production 2026-11-25 (journey runs 45628751790, 45635334011): a run on
// the free plan pinned to a free model ended "model_not_configured" within
// nine seconds and was failed for good. Two faults made that:
// - a chain in which no model answered threw the LAST model's error, so a
//   fallback behind a plan (permanent for that model) failed a run whose
//   other candidates were only busy (rate limited, worth waiting for);
// - a pinned model hidden after a 404 was no longer listed, and a pin that
//   cannot be resolved got no fallbacks at all, for an hour.

const OR_MODELS = "https://openrouter.ai/api/v1/models";
const NV_MODELS = "https://integrate.api.nvidia.com/v1/models";
const UNO_MODELS = "https://api.unorouter.com/v1/models";
const saved = {
  or: process.env.OPENROUTER_API_KEY,
  nv: process.env.NVIDIA_API_KEY,
  uno: process.env.UNOROUTER_API_KEY,
};

beforeEach(() => {
  process.env.OPENROUTER_API_KEY = "or-key";
  process.env.NVIDIA_API_KEY = "nv-key";
  resetGatewayModelCache();
});
afterEach(() => {
  for (const [name, value] of [
    ["OPENROUTER_API_KEY", saved.or],
    ["NVIDIA_API_KEY", saved.nv],
    ["UNOROUTER_API_KEY", saved.uno],
  ] as const)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  resetGatewayModelCache();
});

function answer(text: string) {
  return new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
}

function gateway(reply: (model: string) => Response) {
  const tried: string[] = [];
  const impl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) === OR_MODELS)
      return Response.json({
        data: [{ id: "acme/gratis-70b:free" }, { id: "acme/gated-70b:free" }],
      });
    if (String(url) === UNO_MODELS)
      return Response.json({
        data: [
          { id: "gpt-6:free" },
          { id: "gemma-4-12b:free" },
          { id: "claude-haiku-5-5:free" },
        ],
      });
    if (String(url) === NV_MODELS)
      return Response.json({
        data: [
          { id: "nvidia/nemotron-3-ultra-550b-a55b" },
          { id: "meta/llama-3.3-70b-instruct" },
        ],
      });
    const model = String(JSON.parse(String(init?.body)).model);
    tried.push(model);
    return reply(model);
  }) as typeof fetch;
  return { impl, tried };
}

const busy = () => new Response("slow down", { status: 429 });
const gated = () =>
  new Response("This model requires Starter or higher.", { status: 403 });
const gone = () => new Response("no such model", { status: 404 });

async function run(ref: string, impl: typeof fetch) {
  return new GatewayProvider({ ref, autoFallback: true, fetchImpl: impl })
    .complete({
      requestId: `r-${ref}`,
      role: "STRONG",
      messages: [{ role: "user", content: "Hallo" }],
    })
    .catch((error: unknown) => error);
}

describe("a model chain in which no model answered", () => {
  it("is worth waiting for when a candidate was only busy", async () => {
    // The pinned NVIDIA model is busy (429: its service is skipped); the
    // fallbacks on another service are behind a plan, the last one too.
    const { impl, tried } = gateway((model) =>
      model.startsWith("acme/") ? gated() : busy(),
    );
    const error = await run("nvidia:nvidia/nemotron-3-ultra-550b-a55b", impl);
    expect(tried.length).toBeGreaterThan(1);
    // The last candidate was behind a plan; the run must not fail for good.
    expect(providerRefusalOf(error)).toMatchObject({
      code: "rate_limited",
      transient: true,
    });
  });

  it("stays a permanent refusal when every candidate refused for good", async () => {
    const { impl } = gateway(() => gone());
    const error = await run("nvidia:nvidia/nemotron-3-ultra-550b-a55b", impl);
    expect(providerRefusalOf(error)).toMatchObject({
      code: "model_not_configured",
      transient: false,
    });
  });
});

describe("a pinned model hidden after a 404", () => {
  it("still falls back to the other free models", async () => {
    const { impl, tried } = gateway((model) =>
      model === "nvidia/nemotron-3-ultra-550b-a55b"
        ? gone()
        : answer(`from ${model}`),
    );
    hideModel("nvidia:nvidia/nemotron-3-ultra-550b-a55b");
    const result = await run("nvidia:nvidia/nemotron-3-ultra-550b-a55b", impl);
    expect(result).toMatchObject({ text: expect.stringMatching(/^from /) });
    expect(tried.at(-1)).not.toBe("nvidia/nemotron-3-ultra-550b-a55b");
  });
});

// The runtime sync of 2026-11-17 measured "Chat probe claude-haiku-5-5:free:
// HTTP 403 rejected": UnoRouter listed a model as free and refused every
// call. A person on the free plan who picks such a model gets an answer
// from another free model instead of a failed run.
describe("a model with the Free badge, refused by its provider", () => {
  for (const [label, body] of [
    ["behind a plan", "This model requires Starter or higher."],
    ["refused", "Forbidden"],
  ] as const)
    it(`still answers from another free model (${label})`, async () => {
      process.env.UNOROUTER_API_KEY = "uno-key";
      const { impl, tried } = gateway((model) =>
        model === "gpt-6:free"
          ? new Response(body, { status: 403 })
          : answer(`from ${model}`),
      );
      const result = await run("unorouter:gpt-6:free", impl);
      expect(tried[0]).toBe("gpt-6:free");
      expect(result).toMatchObject({ text: expect.stringMatching(/^from /) });
      expect(tried.at(-1)).not.toBe("gpt-6:free");
    });
});

// UnoRouter's own provider data, 2026-12-08: every channel of the Haiku sits
// in China, so a prompt goes there only after the account owner consented,
// and that consent never covers a customer's data (models/catalog.ts).
describe("a UnoRouter model only served through channels that need a consent", () => {
  it("is not offered and not asked, also when picked before", async () => {
    process.env.UNOROUTER_API_KEY = "uno-key";
    const { impl, tried } = gateway((model) => answer(`from ${model}`));
    const { models } = await listGatewayModels({ fetchImpl: impl });
    expect(models.map((model) => model.ref)).not.toContain(
      "unorouter:claude-haiku-5-5:free",
    );
    expect(models.map((model) => model.ref)).toContain(
      "unorouter:gemma-4-12b:free",
    );
    const result = await run("unorouter:claude-haiku-5-5:free", impl);
    expect(tried).not.toContain("claude-haiku-5-5:free");
    expect(result).toMatchObject({ text: expect.stringMatching(/^from /) });
  });

  it("is hidden for a day when UnoRouter answers consent_required", async () => {
    process.env.UNOROUTER_API_KEY = "uno-key";
    const consent = JSON.stringify({
      error: {
        code: "consent_required",
        message:
          "gpt-6:free needs your consent for these providers: relay-a (China).",
        type: "new_api_error",
      },
    });
    const { impl, tried } = gateway((model) =>
      model === "gpt-6:free"
        ? new Response(consent, { status: 403 })
        : answer(`from ${model}`),
    );
    const result = await run("unorouter:gpt-6:free", impl);
    expect(tried.filter((model) => model === "gpt-6:free")).toHaveLength(1);
    expect(result).toMatchObject({ text: expect.stringMatching(/^from /) });
    const later = Date.now() + 2 * 60 * 60 * 1000;
    vi.setSystemTime(later);
    try {
      const { models } = await listGatewayModels({ fetchImpl: impl });
      expect(models.map((model) => model.ref)).not.toContain(
        "unorouter:gpt-6:free",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

// Provider diagnostics 2026-11-25: the Kunya key was rejected (HTTP 401)
// while the Rouge Agent pins its premium models (Kunya's) for paid plans.
// A paid pin whose service refuses still answers: free models last, at no
// extra cost, instead of a failed run.
describe("a paid pin whose service refuses", () => {
  it("falls back to a free model as the last resort", async () => {
    const tried: string[] = [];
    const impl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === OR_MODELS)
        return Response.json({
          data: [
            {
              id: "acme/premium-70b",
              pricing: { prompt: "0.000002", completion: "0.000006" },
            },
            {
              id: "acme/premium-405b",
              pricing: { prompt: "0.000003", completion: "0.000009" },
            },
          ],
        });
      if (String(url) === NV_MODELS)
        return Response.json({ data: [{ id: "meta/llama-3.3-70b-instruct" }] });
      const model = String(JSON.parse(String(init?.body)).model);
      tried.push(model);
      if (model.startsWith("acme/"))
        return new Response('{"error":"Invalid or missing API key"}', {
          status: 401,
        });
      return answer(`from ${model}`);
    }) as typeof fetch;
    const result = await run("openrouter:acme/premium-70b", impl);
    expect(result).toMatchObject({
      text: "from meta/llama-3.3-70b-instruct",
    });
    expect(tried[0]).toBe("acme/premium-70b");
  });
});

// Production 2026-12-14 (journey run 49400980112): the free run's model,
// a UnoRouter free model, answered 429; the chain then dropped every other
// UnoRouter model, NVIDIA was limited too, and the run failed. UnoRouter caps
// each free model on its own (one request a minute per model and account).
describe("a UnoRouter free model at its one-a-minute cap", () => {
  it("leaves the service's other free models open", async () => {
    process.env.UNOROUTER_API_KEY = "uno-key";
    const { impl, tried } = gateway((model) =>
      model === "gpt-6:free"
        ? new Response("1 request per minute per free model", {
            status: 429,
            headers: { "retry-after": "38", "x-ratelimit-limit": "1" },
          })
        : model.startsWith("acme/")
          ? gated()
          : model.endsWith(":free")
            ? answer(`from ${model}`)
            : busy(),
    );
    const result = await run("unorouter:gpt-6:free", impl);
    expect(tried[0]).toBe("gpt-6:free");
    expect(result).toMatchObject({ text: "from gemma-4-12b:free" });
  });

  it("waits out the time it asked for behind the other models", async () => {
    process.env.UNOROUTER_API_KEY = "uno-key";
    const { coolingDown } = await import("@/lib/gateway/models");
    const { impl } = gateway((model) =>
      model === "gpt-6:free"
        ? new Response("slow down", {
            status: 429,
            headers: { "retry-after": "38" },
          })
        : answer(`from ${model}`),
    );
    await run("unorouter:gpt-6:free", impl);
    const now = Date.now();
    expect(coolingDown("unorouter:gpt-6:free", now)).toBe(true);
    expect(coolingDown("unorouter:gpt-6:free", now + 39_000)).toBe(false);
    expect(coolingDown("unorouter:gemma-4-12b:free", now)).toBe(false);
  });
});
