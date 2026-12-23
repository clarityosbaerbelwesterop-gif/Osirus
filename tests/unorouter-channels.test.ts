import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  attemptsFor,
  nextAttempt,
  rateChannels,
} from "@/lib/models/unorouter-channels";
import { catalogModel } from "@/lib/models/catalog";
import { resetGatewayModelCache } from "@/lib/gateway/models";
import { completeGateway } from "@/lib/gateway/stream";

// UnoRouter sends a call to the cheapest live channel unless the call names
// one. 2026-12-23: for GPT-6.1 Sol the twelve cheapest of its 24 channels
// sit in countries without adequate data protection and keep what they get.

const SOL_RECORD = {
  model_ratio: 1,
  completion_ratio: 5,
  group_ratio: { cheap: 0.15, sale: 0.21, plain: 0.56, unsaid: 0.3 },
  group_providers: [
    ["cheap", { prompts: "retains", unsafe_third_country: true }],
    ["plain", { prompts: "none", unsafe_third_country: false }],
    ["unsaid", { prompts: "unknown", unsafe_third_country: false }],
    ["sale", { prompts: "none", unsafe_third_country: false }],
  ],
};

const saved = {
  first: process.env.UNOROUTER_API_KEY_1,
  only: process.env.UNOROUTER_API_KEY,
};

type Call = { url: string; group?: string; key?: string };

/** UnoRouter: the public record of a model, and the answers of its channels. */
function unoRouter(record: unknown, answer: (call: Call) => Response) {
  const calls: Call[] = [];
  const impl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (String(url).includes("/api/pricing/"))
      return record === null
        ? new Response("busy", { status: 503 })
        : Response.json(record);
    const call = {
      url: String(url),
      group: headers["X-Group"],
      key: headers.Authorization,
    };
    calls.push(call);
    return answer(call);
  }) as typeof fetch;
  return { impl, calls };
}

const said = (text: string) =>
  new Response(
    [
      { choices: [{ delta: { content: text } }] },
      {
        choices: [],
        usage: { prompt_tokens: 1_000_000, completion_tokens: 0 },
      },
    ]
      .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
      .join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );

const ask = (impl: typeof fetch, model = "gpt-6.1-sol") =>
  completeGateway({
    ref: `unorouter:${model}`,
    messages: [{ role: "user", content: "Hallo" }],
    fetchImpl: impl,
  });

beforeEach(() => {
  process.env.UNOROUTER_API_KEY_1 = "funded";
  delete process.env.UNOROUTER_API_KEY;
  resetGatewayModelCache();
});

afterEach(() => {
  for (const [name, value] of [
    ["UNOROUTER_API_KEY_1", saved.first],
    ["UNOROUTER_API_KEY", saved.only],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  resetGatewayModelCache();
});

describe("which channels a prompt may take", () => {
  it("only those that keep nothing, cheapest first, with their own price", () => {
    expect(rateChannels(SOL_RECORD)).toEqual({
      dataProtection: "clean",
      channels: [
        { group: "sale", input: 0.42, output: 2.1 },
        { group: "plain", input: 1.12, output: 5.6 },
      ],
    });
  });

  it("none when every channel sits in an unsafe third country", () => {
    expect(
      rateChannels({
        group_providers: {
          a: { prompts: "none", unsafe_third_country: true },
          b: { prompts: "retains" },
        },
      }),
    ).toEqual({ dataProtection: "consent", channels: [] });
  });

  it("takes a channel that adds a hidden instruction only after the others", () => {
    const { channels } = rateChannels({
      model_ratio: 1,
      completion_ratio: 2,
      group_ratio: { "a-prefix": 0.1, "b-nothink": 0.2, c: 0.9 },
      group_providers: {
        "a-prefix": { prompts: "none", unsafe_third_country: false },
        "b-nothink": { prompts: "none", unsafe_third_country: false },
        c: { prompts: "none", unsafe_third_country: false },
      },
    });
    expect(channels.map((channel) => channel.group)).toEqual([
      "c",
      "a-prefix",
      "b-nothink",
    ]);
  });

  it("leaves out a name that cannot be sent as a header", () => {
    expect(
      rateChannels({
        group_providers: {
          "a\r\nX-Evil: 1": { prompts: "none", unsafe_third_country: false },
        },
      }).channels,
    ).toEqual([]);
  });

  it("the snapshot names a channel for every model it lets customers use", () => {
    for (const id of ["claude-opus-5-6", "gpt-6.1-sol", "grok-4.7"])
      expect(catalogModel(id)?.channels?.length, id).toBeGreaterThan(0);
  });
});

describe("the order of attempts", () => {
  const lanes = ["a", "b"].map((group) => ({ group, input: 1, output: 1 }));

  it("tries the first key on each channel, then the spare key", () => {
    const order = attemptsFor(["k1", "k2"], lanes);
    expect(order.map(({ key, channel }) => `${key} ${channel?.group}`)).toEqual(
      ["k1 a", "k1 b", "k2 a"],
    );
  });

  it("goes straight to the spare key when the first one is refused", () => {
    const order = attemptsFor(["k1", "k2"], lanes);
    expect(nextAttempt(order, 0, true)).toBe(2);
    expect(nextAttempt(order, 2, true)).toBe(-1);
  });
});

describe("a call to UnoRouter", () => {
  it("names the cheapest channel that keeps nothing", async () => {
    // Arrange
    const { impl, calls } = unoRouter(SOL_RECORD, () => said("Hallo"));

    // Act
    const answer = await ask(impl);

    // Assert
    expect(answer.text).toBe("Hallo");
    expect(calls.map((call) => call.group)).toEqual(["sale"]);
  });

  it("goes to the next such channel when the first is down, and charges its price", async () => {
    // Arrange
    const { impl, calls } = unoRouter(SOL_RECORD, (call) =>
      call.group === "sale"
        ? Response.json(
            {
              error: {
                message:
                  'Your pinned provider groups for model "gpt-6.1-sol" are currently unavailable, but the model is still served by other providers.',
                code: "get_channel_failed",
              },
            },
            { status: 404 },
          )
        : said("Hallo"),
    );

    // Act
    const answer = await ask(impl);

    // Assert: one million input tokens on the dearer channel
    expect(calls.map((call) => call.group)).toEqual(["sale", "plain"]);
    expect(answer.usage.costUsd).toBeCloseTo(1.12, 5);
  });

  it("is not made when the model has lost its last such channel", async () => {
    // Arrange: the snapshot still lists one
    const { impl, calls } = unoRouter(
      {
        group_providers: {
          cheap: { prompts: "retains", unsafe_third_country: true },
        },
      },
      () => said("Hallo"),
    );

    // Act and assert
    await expect(ask(impl)).rejects.toMatchObject({
      code: "model_not_configured",
    });
    expect(calls).toEqual([]);
  });

  it("uses the snapshot's channel while the public record cannot be read", async () => {
    // Arrange
    const { impl, calls } = unoRouter(null, () => said("Hallo"));

    // Act
    await ask(impl);

    // Assert
    expect(calls[0].group).toBe(
      catalogModel("gpt-6.1-sol")?.channels?.[0].group,
    );
  });

  it("treats a channel this key may not use as closed, not the key as refused", async () => {
    // Arrange
    const { impl, calls } = unoRouter(SOL_RECORD, (call) =>
      call.group === "sale"
        ? Response.json(
            { error: { message: "No permission to access group sale" } },
            { status: 403 },
          )
        : new Response("upstream error", { status: 502 }),
    );

    // Act and assert
    await expect(ask(impl)).rejects.toMatchObject({
      code: "provider_unavailable",
    });
    expect(calls.map((call) => call.group)).toEqual(["sale", "plain"]);
    const { impl: closed } = unoRouter(SOL_RECORD, () =>
      Response.json(
        { error: { message: "No permission to access group sale" } },
        { status: 403 },
      ),
    );
    await expect(ask(closed)).rejects.toMatchObject({
      code: "provider_unavailable",
    });
  });

  it("does not mistake an empty spare key for an empty account", async () => {
    // Arrange: the funded key is disturbed, the old spare key has no credit
    process.env.UNOROUTER_API_KEY = "spare";
    const { impl } = unoRouter(SOL_RECORD, (call) =>
      call.key === "Bearer spare"
        ? new Response("insufficient balance", { status: 402 })
        : new Response("upstream error", { status: 502 }),
    );

    // Act and assert: a disturbance, after which the models stay listed
    await expect(ask(impl)).rejects.toMatchObject({
      code: "provider_unavailable",
    });
  });
});
