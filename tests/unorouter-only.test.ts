import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nvidiaKeys, openRouterKeys, unoRouterOnly } from "@/lib/env";
import { modelAllowed, type ModelAccess } from "@/lib/gateway/access";
import { capsEachModel } from "@/lib/gateway/routing";
import { resolveCodeMode } from "@/lib/gateway/code-modes";
import { currentRef } from "@/lib/gateway/model-source";
import {
  listGatewayModels,
  resetGatewayModelCache,
  verifiedFastModels,
  verifiedTopModels,
} from "@/lib/gateway/models";
import { GatewayProvider } from "@/lib/gateway/provider";
import { configuredProviders } from "@/lib/gateway/providers";
import type { QuotaStatus } from "@/lib/billing/quota";

// Owner's decision 2026-12-23: every model from UnoRouter. The switch is
// OSIRUS_MODEL_SOURCE=unorouter; the other services' keys stay in place.

const ENV = [
  "OSIRUS_MODEL_SOURCE",
  "UNOROUTER_API_KEY",
  "UNOROUTER_API_KEY_1",
  "UNOROUTER_API_KEY_2",
  "UNOROUTER_API_KEY_3",
  "OPENROUTER_API_KEY",
  "NVIDIA_API_KEY",
] as const;
const saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));

/** What UnoRouter lists: customers' models, a China-only one, a free one. */
const LISTED = [
  "claude-sonnet-5-6",
  "claude-opus-5-6",
  "claude-fable-5.2",
  "gpt-6.1-sol",
  "gpt-6-astra",
  "gpt-6.2-astra",
  "gpt-5.6-luna",
  "grok-4.7",
  "kimi-k3",
  "gpt-6:free",
];

const listing = (async (url: RequestInfo | URL) =>
  String(url).endsWith("/models")
    ? Response.json({ data: LISTED.map((id) => ({ id })) })
    : new Response("not here", { status: 404 })) as typeof fetch;

const FREE_PLAN: ModelAccess = {
  unlimited: false,
  freeOnly: true,
  quota: { plan: "free" } as QuotaStatus,
};
const ULTRA: ModelAccess = {
  unlimited: false,
  freeOnly: false,
  quota: { plan: "ultra_200" } as QuotaStatus,
};

beforeEach(() => {
  for (const name of ENV) delete process.env[name];
  process.env.OSIRUS_MODEL_SOURCE = "unorouter";
  process.env.UNOROUTER_API_KEY_1 = "uno";
  process.env.OPENROUTER_API_KEY = "or";
  process.env.NVIDIA_API_KEY = "nv";
  resetGatewayModelCache();
});

afterEach(() => {
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetGatewayModelCache();
});

describe("the switch", () => {
  it("leaves UnoRouter as the only service", () => {
    expect(configuredProviders().map((provider) => provider.id)).toEqual([
      "unorouter",
    ]);
    expect([nvidiaKeys(), openRouterKeys()]).toEqual([[], []]);
  });

  it("does nothing without a UnoRouter key, so the product keeps its models", () => {
    delete process.env.UNOROUTER_API_KEY_1;
    expect(unoRouterOnly()).toBe(false);
    expect(configuredProviders().map((provider) => provider.id)).toContain(
      "openrouter",
    );
  });

  it("is off unless it is set", () => {
    delete process.env.OSIRUS_MODEL_SOURCE;
    expect(currentRef("nvidia:z-ai/glm-5.2")).toBe("nvidia:z-ai/glm-5.2");
    expect(capsEachModel("unorouter:gpt-6.1-sol")).toBe(false);
  });
});

describe("the models on offer", () => {
  it("are those whose channels a customer's prompt may take, none of the free ones", async () => {
    // Act
    const { models } = await listGatewayModels({ fetchImpl: listing });

    // Assert
    const ids = models.map((model) => model.id);
    expect(ids).toContain("claude-opus-5-6");
    expect(ids).not.toContain("kimi-k3");
    expect(ids).not.toContain("gpt-6:free");
    expect(new Set(models.map((model) => model.provider))).toEqual(
      new Set(["unorouter"]),
    );
  });

  it("lead with the best value, and with the small one for quick answers", async () => {
    // Act
    const { models } = await listGatewayModels({ fetchImpl: listing });

    // Assert
    expect(verifiedTopModels(models).map((model) => model.id)).toEqual([
      "claude-sonnet-5-6",
      "gpt-6.1-sol",
      "claude-opus-5-6",
      "grok-4.7",
      "gpt-6-astra",
      "claude-fable-5.2",
    ]);
    expect(verifiedFastModels(models).map((model) => model.id)).toEqual([
      "gpt-5.6-luna",
    ]);
  });

  it("leave the free plan the cheap ones and nothing dear", async () => {
    // Act
    const { models } = await listGatewayModels({ fetchImpl: listing });
    const open = models.filter((model) => modelAllowed(model, FREE_PLAN));

    // Assert
    expect(open.map((model) => model.id).sort()).toEqual([
      "gpt-5.6-luna",
      "grok-4.7",
    ]);
  });

  it("carry Code's Ultra mode", async () => {
    // Act
    const { models } = await listGatewayModels({ fetchImpl: listing });
    const mode = resolveCodeMode("ultra", models, new Map(), ULTRA);

    // Assert
    expect(mode?.roles.CODING).toEqual(["unorouter:claude-opus-5-6"]);
    expect(mode?.roles.THINKING).toEqual([
      "unorouter:claude-fable-5.2",
      "unorouter:gpt-6.2-astra",
    ]);
  });
});

describe("a model saved before the switch", () => {
  it.each([
    ["openrouter:anthropic/claude-sonnet-5.6", "unorouter:claude-sonnet-5-6"],
    ["openrouter:openai/gpt-6.1-sol", "unorouter:gpt-6.1-sol"],
    ["unorouter:gpt-6-astra", "unorouter:gpt-6-astra"],
    // Only through China on UnoRouter, or not there: the nearest one.
    ["openrouter:moonshotai/kimi-k3", "unorouter:gpt-6.1-sol"],
    ["nvidia:nvidia/nemotron-3-ultra-550b-a55b", "unorouter:gpt-5.6-luna"],
    ["unorouter:gpt-6:free", "unorouter:gpt-5.6-luna"],
    ["", "unorouter:gpt-5.6-luna"],
    // A person's own key stays theirs.
    ["own-openai:gpt-6", "own-openai:gpt-6"],
  ])("%s runs as %s", (before, now) => {
    expect(currentRef(before)).toBe(now);
  });

  it("hands a model that has left the list to another paid one, as there is no free one", async () => {
    // Arrange: Sonnet is not listed any more; every other model answers
    const asked: string[] = [];
    const without = (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).endsWith("/models"))
        return Response.json({
          data: LISTED.filter((id) => id !== "claude-sonnet-5-6").map((id) => ({
            id,
          })),
        });
      if (!String(url).includes("/chat/"))
        return new Response("not here", { status: 404 });
      const { model } = JSON.parse(String(init?.body)) as { model: string };
      asked.push(model);
      return model === "claude-sonnet-5-6"
        ? new Response("model not found", { status: 404 })
        : new Response(
            `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" } }] })}\n\ndata: [DONE]\n\n`,
            { headers: { "content-type": "text/event-stream" } },
          );
    }) as typeof fetch;
    const provider = new GatewayProvider({
      ref: "unorouter:claude-sonnet-5-6",
      autoFallback: true,
      fetchImpl: without,
    });

    // Act
    const answer = await provider.complete({
      requestId: "r",
      role: "STRONG",
      messages: [{ role: "user", content: "Hallo" }],
    });

    // Assert
    expect(answer.text).toBe("ok");
    expect(asked.at(-1)).toBe("gpt-6.1-sol");
  });

  it("answers on UnoRouter in a run that began before", () => {
    const provider = new GatewayProvider({
      ref: "openrouter:anthropic/claude-sonnet-5.6",
      roleRefs: { CODING: ["openrouter:openai/gpt-6.1-sol"] },
    });
    expect(provider.modelId("FAST")).toBe("unorouter:claude-sonnet-5-6");
    expect(provider.modelId("CODING")).toBe("unorouter:gpt-6.1-sol");
  });
});
