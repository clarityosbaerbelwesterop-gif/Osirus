import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayModel } from "../src/lib/gateway/models";

// A routine answers within its cost ceiling: a model too dear for it is left
// out, and a smaller class writes instead of nobody.

const world = vi.hoisted(() => ({
  models: [] as unknown[],
  asked: [] as Array<{ ref: string; maxTokens?: number }>,
}));

vi.mock("../src/lib/gateway/models", async (original) => ({
  ...(await original<typeof import("../src/lib/gateway/models")>()),
  listGatewayModels: async () => ({ models: world.models }),
}));
vi.mock("@/lib/byok/store", () => ({
  ownProviderSpecs: async () => [],
  ownKeyModels: async () => [],
}));
vi.mock("../src/lib/gateway/bot-request", () => ({
  completeBot: async (
    _: string,
    input: { ref: string; maxTokens?: number },
  ) => {
    world.asked.push({ ref: input.ref, maxTokens: input.maxTokens });
    return {
      text: "Fertig.",
      usage: { inputTokens: 1_000, outputTokens: 500 },
    };
  },
}));
vi.mock("../src/lib/gateway/usage", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  recordGatewayCall: async () => undefined,
}));

const { answerRoom, botAnswer } = await import("../src/lib/gateway/answer");

const model = (id: string, input: number, output: number): GatewayModel => ({
  ref: `openrouter:${id}`,
  provider: "openrouter",
  providerLabel: "Test",
  id,
  name: id,
  vendor: id.split("/")[0]!,
  free: false,
  reasoning: false,
  contextLength: 200_000,
  inputPerMillionUsd: input,
  outputPerMillionUsd: output,
  rank: 1,
});

beforeEach(() => {
  world.asked = [];
});

describe("how long a model may answer", () => {
  const ceiling = { costUsd: 0.1, maxTokens: 8_000 };

  it("is the full length when the price allows it", () => {
    expect(answerRoom(model("a/cheap", 0.5, 2), 4_000, ceiling)).toBe(8_000);
  });

  it("is what the rest of the money buys", () => {
    // 1,000 tokens read cost 0.005 USD; 0.095 USD buy 3,800 at 25 USD.
    expect(answerRoom(model("a/dear", 5, 25), 4_000, ceiling)).toBe(3_800);
  });

  it("is nothing when that is too short for an answer", () => {
    expect(answerRoom(model("a/dearest", 15, 75), 4_000, ceiling)).toBe(0);
  });
});

describe("an answer with a ceiling", () => {
  const ask = (costUsd: number) =>
    botAnswer({
      identity: {
        userId: "00000000-0000-4000-8000-000000000001",
        organizationId: "00000000-0000-4000-8000-000000000002",
        workspaceId: "00000000-0000-4000-8000-000000000003",
      } as Parameters<typeof botAnswer>[0]["identity"],
      user: { email: null },
      bot: null,
      content: "Fasse meinen Tag zusammen.",
      surface: "routine",
      access: { unlimited: false, freeOnly: false, quota: null },
      tier: "top",
      ceiling: { costUsd, maxTokens: 8_000 },
    });

  it("comes from a smaller class when the best one is too dear", async () => {
    world.models = [
      model("anthropic/claude-opus-5.5", 15, 75),
      model("z-ai/glm-5.3-flash", 0.1, 0.4),
    ];

    const answer = await ask(0.05);

    expect(answer).toMatchObject({ text: "Fertig." });
    expect(world.asked).toEqual([
      { ref: "openrouter:z-ai/glm-5.3-flash", maxTokens: 8_000 },
    ]);
  });

  it("asks nobody when every model is too dear", async () => {
    world.models = [model("anthropic/claude-opus-5.5", 15, 75)];

    expect(await ask(0.05)).toEqual({ error: "over_ceiling" });
    expect(world.asked).toEqual([]);
  });
});
