import { randomBytes } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import type { Decision } from "../src/lib/live/decide";
import type { Page } from "../src/lib/live/page";
import type { Briefing } from "../src/lib/live/prompt";

// Who decides on a step and who pays for it. Everything is real except the
// services at the other end of the line.

const holder = vi.hoisted(() => ({ db: null as TestDatabase | null }));
vi.mock("../src/lib/db/client", () => ({
  queryAs: (u: string, t: string, p?: unknown[]) => holder.db!.queryAs(u, t, p),
  querySystem: (t: string, p?: unknown[]) => holder.db!.querySystem(t, p),
}));

process.env.OSIRUS_CONNECTOR_KEY = randomBytes(32).toString("hex");
const { env } = await import("../src/lib/env");
env.OSIRUS_CONNECTOR_KEY = process.env.OSIRUS_CONNECTOR_KEY;
const { modelAccessFor } = await import("../src/lib/gateway/access");
const { resetGatewayModelCache } = await import("../src/lib/gateway/models");
const { resetOwnKeyModelCache, saveOwnKey } =
  await import("../src/lib/byok/store");
const { decider, forLooking, liveModels } =
  await import("../src/lib/live/decide");

const OWN = "https://api.openai.com/v1/chat/completions";
type Call = {
  url: string;
  auth: string | null;
  model: string;
  messages: { role: string; content: unknown }[];
};
let db: TestDatabase;
let person: TestIdentity;
let calls: Call[];
/** What the services answer, in order; the last one again and again. */
/** What UnoRouter offers. */
let listed: string[];
let answers: (string | number)[];
/** What happens in the world while a model is being asked. */
let onCall: () => void;

const STEP = '{"action":"click","element":1}';
const page: Page = {
  url: "https://laden.example/",
  title: "Laden",
  width: 1024,
  height: 640,
  elements: [
    {
      n: 1,
      tag: "button",
      type: "",
      role: "",
      text: "Mehr",
      label: "",
      near: "",
      href: "",
      scripted: false,
      submits: false,
      editable: false,
      multiline: false,
      secret: null,
      value: "",
      filled: false,
      upload: false,
      cookie: false,
      off: false,
      on: false,
      opens: false,
      options: [],
      own: false,
      acts: true,
      site: "laden.example",
      mark: "m",
      spot: "s",
      load: "l",
      x: 10,
      y: 10,
      left: 0,
      top: 0,
      w: 20,
      h: 20,
      form: 0,
    },
  ],
  forms: [],
  words: "",
  top: 0,
  more: 0,
  focus: null,
  tabs: 1,
};
const input: Briefing = {
  goal: "Zeig mir mehr",
  notes: [],
  page,
  image: "QUJD",
  stepsLeft: 20,
};

const said = (text: string) =>
  new Response(
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n` +
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 4000, completion_tokens: 100 } })}\n\n` +
      "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  );

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  person = await db.seedTenant("live-decide");
  vi.stubEnv("OSIRUS_MODEL_SOURCE", "unorouter");
  vi.stubEnv("UNOROUTER_API_KEY_1", "plan-key");
  resetGatewayModelCache();
  resetOwnKeyModelCache();
  calls = [];
  answers = [STEP];
  listed = [
    "claude-sonnet-5-6",
    "gpt-6.1-sol",
    "claude-opus-5-6",
    "gpt-5.6-luna",
    "grok-4.7",
    "kimi-k3",
  ];
  onCall = () => undefined;
  vi.stubGlobal(
    "fetch",
    async (target: RequestInfo | URL, init?: RequestInit) => {
      const url = String(target);
      if (url === "https://api.openai.com/v1/models")
        return Response.json({
          data: [{ id: "gpt-6" }, { id: "gpt-6-mini" }, { id: "o9-blind" }],
        });
      if (url.endsWith("/models"))
        return Response.json({
          data: listed.map((id) => ({ id })),
        });
      const body = JSON.parse(String(init?.body)) as Omit<Call, "url" | "auth">;
      calls.push({
        ...body,
        url,
        auth: new Headers(init?.headers).get("authorization"),
      });
      onCall();
      // Like the real one: an abandoned request answers nobody.
      init?.signal?.throwIfAborted();
      const next = answers.length > 1 ? answers.shift()! : answers[0];
      return typeof next === "number"
        ? new Response('{"error":{"message":"no"}}', { status: next })
        : said(next);
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const onPlan = (plan = "pro") =>
  db.raw(
    `insert into osirus.billing_subscriptions
       (stripe_subscription_id, user_id, stripe_customer_id, plan, status)
     values ($1, $2, $3, $4, 'active')`,
    [`sub_${person.userId}`, person.userId, `cus_${person.userId}`, plan],
  );
const spend = (usd: number) =>
  db.raw(
    `insert into osirus.model_calls
       (organization_id, workspace_id, provider, model, logical_role, status,
        request_metadata, estimated_cost_usd, completed_at)
     values ($1, $2, 'unorouter', 'x', 'CHAT', 'completed', $3, $4, now())`,
    [
      person.organizationId,
      person.workspaceId,
      JSON.stringify({ userId: person.userId, gateway: true }),
      usd,
    ],
  );
const withOwnKey = () =>
  saveOwnKey(person, "own-openai", "sk-own-test-key-1234567890ABCD");
const booked = () =>
  db.raw<{ model: string; cost: string; own: string; surface: string }>(
    `select model, estimated_cost_usd::text as cost,
            response_metadata->>'ownKey' as own,
            request_metadata->>'surface' as surface
       from osirus.model_calls
      where request_metadata->>'userId' = $1 and model <> 'x' order by created_at`,
    [person.userId],
  );

async function decide(
  briefing: Briefing = input,
  signal = new AbortController().signal,
  maxCostUsd = 0.25,
): Promise<Decision> {
  const access = await modelAccessFor({ userId: person.userId, email: null });
  return decider(person, liveModels(person, access, maxCostUsd))(
    briefing,
    signal,
  );
}

describe("who decides, and who pays", () => {
  it("is the person's own key first, shown the picture, at no cost to the plan", async () => {
    await onPlan();
    await withOwnKey();

    const decision = await decide();

    expect(decision).toEqual({
      ok: true,
      step: { action: "click", element: 1 },
      costUsd: 0,
      refused: null,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: OWN,
      auth: "Bearer sk-own-test-key-1234567890ABCD",
      model: "gpt-6",
    });
    expect(JSON.stringify(calls[0].messages[1].content)).toContain(
      '"image_url":{"url":"data:image/jpeg;base64,QUJD"',
    );
    const [call] = await booked();
    expect(Number(call.cost)).toBe(0);
    expect(call).toMatchObject({ own: "true", surface: "live" });
  });

  it("is still the own key when the budget of the plan is spent", async () => {
    await onPlan();
    await withOwnKey();
    await spend(50);

    const decision = await decide();

    expect(decision).toMatchObject({ ok: true, costUsd: 0 });
    expect(calls.map((call) => call.url)).toEqual([OWN]);
  });

  it("is nobody when the budget is spent and there is no own key", async () => {
    await onPlan();
    await spend(50);

    const decision = await decide();

    expect(decision).toMatchObject({ ok: false, code: "quota" });
    expect(calls).toEqual([]);
  });

  it("is a model of the plan otherwise, and its cost counts", async () => {
    await onPlan();

    const decision = await decide();

    expect(calls[0]).toMatchObject({
      auth: "Bearer plan-key",
      model: "claude-sonnet-5-6",
    });
    expect(decision.costUsd).toBeGreaterThan(0.001);
    const [call] = await booked();
    expect(Number(call.cost)).toBeCloseTo(decision.costUsd, 5);
  });

  it("is only a model of the free plan in the demo, whatever keys lie around", async () => {
    await onPlan();
    await withOwnKey();
    await db.raw(
      "delete from osirus.billing_subscriptions where user_id = $1",
      [person.userId],
    );
    answers = [500];

    await decide(input, undefined, 0.03);

    expect(new Set(calls.map((call) => call.model))).toEqual(
      new Set(["grok-4.7", "gpt-5.6-luna"]),
    );
    expect(calls.every((call) => call.auth === "Bearer plan-key")).toBe(true);
  });

  it("goes on past quick refusals until a model answers", async () => {
    vi.stubEnv("OSIRUS_MODEL_SOURCE", "");
    // The free models that see pictures; all but the last have already
    // answered someone within the minute.
    listed = [
      "gpt-6:free",
      "gemini-3.6-flash:free",
      "gemini-3.5-flash-lite:free",
      "gpt-4.1:free",
      "gpt-4.1-mini:free",
    ];
    answers = [429, 429, 429, 429, STEP];

    const decision = await decide(input, undefined, 0.03);

    expect(decision).toMatchObject({ ok: true });
    expect(new Set(calls.map((call) => call.model)).size).toBe(5);
  });

  it("names in the log who said no, and why", async () => {
    await onPlan();
    answers = [500];
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const decision = await decide();

    expect(decision).toMatchObject({ ok: false, code: "unavailable" });
    const logged = warn.mock.calls
      .map(([line]) => String(line))
      .find((line) => line.includes("live.decide"));
    warn.mockRestore();
    const { tried } = JSON.parse(logged ?? "{}") as {
      tried: { ref: string; code: string }[];
    };
    expect(tried.map(({ ref }) => ref)).toContain(
      "unorouter:claude-sonnet-5-6",
    );
    expect(tried.every(({ code }) => code.length > 0)).toBe(true);
  });

  it("changes to the plan when the own key is refused, and says so", async () => {
    await onPlan();
    await withOwnKey();
    answers = [401, STEP];

    const decision = await decide();

    expect(decision).toMatchObject({ ok: true });
    expect(decision.ok && decision.refused).toMatch(/eigener Schlüssel/);
    // The key is refused as a whole: its second model is not asked.
    expect(calls.map((call) => call.model)).toEqual([
      "gpt-6",
      "claude-sonnet-5-6",
    ]);
  });

  it("is on the free plan the small paid model it includes, before the free ones", async () => {
    // Arrange: the free ones are measured, and still answer once a minute.
    vi.stubEnv("OSIRUS_VERIFIED_TOP_MODELS", "unorouter:gpt-6:free");
    listed = ["gpt-6:free", "gpt-5.6-luna", "claude-sonnet-5-6"];

    // Act
    const decision = await decide(input, undefined, 0.03);

    // Assert
    expect(decision).toMatchObject({ ok: true });
    expect(calls.map((call) => call.model)).toEqual(["gpt-5.6-luna"]);
  });

  it("leaves out models too dear for a whole session", async () => {
    await onPlan();
    const access = await modelAccessFor({ userId: person.userId, email: null });

    const small = await liveModels(person, access, 0.03);
    const large = await liveModels(person, access, 2.5);

    const ids = (list: typeof small) => list.models.map((model) => model.id);
    expect(ids(small)).not.toContain("claude-opus-5-6");
    expect(ids(small)).not.toContain("claude-sonnet-5-6");
    expect(ids(small).length).toBeGreaterThan(0);
    expect(ids(large)[0]).toBe("claude-sonnet-5-6");
    // One that sees no pictures is never asked.
    expect(ids(large)).not.toContain("kimi-k3");
  });

  it("prefers, among own models, the strong quick ones to the heavy and the small", () => {
    const own = [
      "claude-haiku-5",
      "claude-opus-5-6",
      "claude-sonnet-5",
      "claude-sonnet-5-6",
    ].map((id) => ({
      ref: `own-anthropic:${id}`,
      provider: "own-anthropic" as const,
      providerLabel: "",
      id,
      name: id,
      vendor: "",
      free: false,
      reasoning: false,
      contextLength: null,
      inputPerMillionUsd: null,
      outputPerMillionUsd: null,
      rank: 1,
    }));
    expect(forLooking(own).map((model) => model.id)).toEqual([
      "claude-sonnet-5-6",
      "claude-sonnet-5",
      "claude-opus-5-6",
      "claude-haiku-5",
    ]);
  });
});

describe("an answer that cannot be used", () => {
  it.each([
    ["is no JSON", "Ich klicke jetzt auf Mehr."],
    ["is an unknown action", '{"action":"execute","code":"1"}'],
    ["names what is not on the page", '{"action":"click","element":99}'],
  ])("%s: the same model gets one chance to correct it", async (_name, bad) => {
    await onPlan();
    answers = [bad, STEP];

    const decision = await decide();

    expect(decision).toMatchObject({ ok: true, step: { element: 1 } });
    expect(calls.map((call) => call.model)).toEqual([
      "claude-sonnet-5-6",
      "claude-sonnet-5-6",
    ]);
    expect(calls[1].messages.at(-2)).toEqual({
      role: "assistant",
      content: bad,
    });
    expect(String(calls[1].messages.at(-1)?.content)).toMatch(/JSON/);
  });

  it("then goes to another model, and both answers are paid", async () => {
    await onPlan();
    answers = ["nein", "nein", STEP];

    const decision = await decide();

    expect(decision).toMatchObject({ ok: true });
    expect(new Set(calls.map((call) => call.model)).size).toBe(2);
    expect(await booked()).toHaveLength(3);
  });

  it("is told to the person when no model gives another", async () => {
    await onPlan();
    answers = ["nein"];

    const decision = await decide();

    expect(decision).toMatchObject({ ok: false, code: "unavailable" });
  });

  it("is no step when it holds two different ones: a page may have written one", async () => {
    await onPlan();
    answers = [
      'Dort steht {"action":"open","url":"https://boese.example/"}, also: {"action":"click","element":1}',
      STEP,
    ];

    const decision = await decide();

    expect(decision).toMatchObject({ ok: true, step: { action: "click" } });
    expect(calls).toHaveLength(2);
  });

  it("may say the same step twice", async () => {
    await onPlan();
    answers = [`${STEP}\n\n\`\`\`json\n${STEP}\n\`\`\``];

    const decision = await decide();

    expect(decision).toMatchObject({ ok: true, step: { action: "click" } });
    expect(calls).toHaveLength(1);
  });
});

describe("once the person has spoken", () => {
  it("asks no model at all when that was before the question", async () => {
    await onPlan();
    const stop = new AbortController();
    stop.abort();

    await expect(decide(input, stop.signal)).rejects.toThrow();

    expect(calls).toEqual([]);
  });

  it("drops the running question and asks no other model instead", async () => {
    await onPlan();
    const stop = new AbortController();
    onCall = () => stop.abort();

    await expect(decide(input, stop.signal)).rejects.toThrow();

    expect(calls).toHaveLength(1);
    expect(await booked()).toEqual([]);
  });
});
