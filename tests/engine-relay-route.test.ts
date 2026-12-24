import { beforeEach, describe, expect, it, vi } from "vitest";

// The relay answers a Code run's engine only within the person's usage
// budget, like every other model call of theirs (billing/enforce.ts):
// a spent budget, no plan, or a budget that cannot be read is refused
// before any model is asked. Owners are not metered.

const state = vi.hoisted(() => ({
  enforced: true,
  owner: false,
  quota: { allowed: true, reason: "ok" } as {
    allowed: boolean;
    reason: string;
  } | null,
  relayed: 0,
  chain: ["openrouter:acme/coder-70b"],
  keysLoaded: 0,
  keysAtHand: [] as string[],
  touched: [] as string[],
}));

vi.mock("@/lib/engine/relay-token", () => ({
  verifyRelayToken: (token: string) =>
    token === "osr1_good"
      ? {
          runId: "11111111-1111-4111-8111-111111111111",
          sessionId: null,
          stageId: null,
          userId: "user-1",
          organizationId: "22222222-2222-4222-8222-222222222222",
          workspaceId: "33333333-3333-4333-8333-333333333333",
          chain: state.chain,
          exp: 9_999_999_999,
        }
      : null,
}));
vi.mock("@/lib/runtime/repository", () => ({
  RuntimeRepository: class {
    async getRun() {
      return {
        workspace_id: "33333333-3333-4333-8333-333333333333",
        status: "running",
        cancel_requested: false,
      };
    }
    async createModelCall() {
      return "call-1";
    }
    async finishModelCall() {
      return undefined;
    }
  },
}));
vi.mock("@/lib/byok/store", () => ({
  ownProviderSpecs: async () => {
    state.keysLoaded += 1;
    return [
      {
        id: "own-openai",
        label: "OpenAI",
        chatUrl: "https://api.openai.com/v1/chat/completions",
        keys: ["sk-own-person-key"],
      },
    ];
  },
  touchOwnKey: async (_identity: unknown, provider: string) => {
    state.touched.push(provider);
  },
}));
vi.mock("@/lib/billing/enforce", () => ({
  quotaEnforced: () => state.enforced,
  quotaStatusFor: async () => {
    if (!state.quota) throw new Error("db down");
    return state.quota;
  },
}));
vi.mock("@/lib/gateway/owners", () => ({
  isOwnerUser: async () => state.owner,
}));
vi.mock("@/lib/engine/relay", () => ({
  relayChat: async (
    grant: { chain: string[] },
    _body: unknown,
    _signal: unknown,
    deps: { record: (call: Record<string, unknown>) => Promise<void> },
  ) => {
    state.relayed += 1;
    const { currentOwnProviders } = await import("@/lib/gateway/providers");
    state.keysAtHand = currentOwnProviders().map((provider) => provider.id);
    await deps.record({
      ref: grant.chain[0],
      model: null,
      status: "completed",
      usage: {},
      costUsd: 0,
      latencyMs: 1,
      errorCode: null,
    });
    return new Response("relayed");
  },
}));

const { POST } = await import("@/app/api/relay/v1/chat/completions/route");

function call(token = "osr1_good") {
  return POST(
    new Request("https://osirus.test/api/relay/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ model: "auto", messages: [] }),
    }),
  );
}

async function code(response: Response) {
  const body = (await response.json()) as { error?: { code?: string } };
  return body.error?.code;
}

beforeEach(() => {
  state.enforced = true;
  state.owner = false;
  state.quota = { allowed: true, reason: "ok" };
  state.relayed = 0;
  state.chain = ["openrouter:acme/coder-70b"];
  state.keysLoaded = 0;
  state.keysAtHand = [];
  state.touched = [];
});

describe("the relay's budget gate", () => {
  it("relays a call within the person's budget", async () => {
    const response = await call();

    expect(response.status).toBe(200);
    expect(state.relayed).toBe(1);
  });

  it("refuses a call once the budget is spent, before any model is asked", async () => {
    state.quota = { allowed: false, reason: "quota_exhausted" };

    const response = await call();

    expect(response.status).toBe(429);
    expect(await code(response)).toBe("quota_exhausted");
    expect(state.relayed).toBe(0);
  });

  it("refuses a call without a plan as needing a subscription", async () => {
    state.quota = { allowed: false, reason: "no_subscription" };

    const response = await call();

    expect(response.status).toBe(402);
    expect(await code(response)).toBe("subscription_required");
  });

  it("refuses while the budget cannot be read, as a retryable error", async () => {
    state.quota = null;

    const response = await call();

    expect(response.status).toBe(503);
    expect(await code(response)).toBe("quota_unknown");
    expect(state.relayed).toBe(0);
  });

  it("does not meter the owner", async () => {
    state.owner = true;
    state.quota = { allowed: false, reason: "quota_exhausted" };

    const response = await call();

    expect(response.status).toBe(200);
  });

  it("does not meter anyone while budgets are not enforced", async () => {
    state.enforced = false;
    state.quota = { allowed: false, reason: "quota_exhausted" };

    const response = await call();

    expect(response.status).toBe(200);
  });

  it("refuses a key that is not a valid grant", async () => {
    const response = await call("osr1_forged");

    expect(response.status).toBe(401);
    expect(state.relayed).toBe(0);
  });

  it("hands a run pinned to the person's own key that key, and notes its use", async () => {
    state.chain = ["own-openai:gpt-6"];

    const response = await call();

    expect(response.status).toBe(200);
    expect(state.keysAtHand).toEqual(["own-openai"]);
    expect(state.touched).toEqual(["own-openai"]);
  });

  it("answers on the person's own key although their budget is spent", async () => {
    state.chain = ["own-openai:gpt-6"];
    state.quota = { allowed: false, reason: "quota_exhausted" };

    const response = await call();

    expect(response.status).toBe(200);
    expect(state.relayed).toBe(1);
  });

  it("still meters a run that can fall back from the person's key to Osirus's models", async () => {
    state.chain = ["own-openai:gpt-6", "openrouter:acme/coder-70b"];
    state.quota = { allowed: false, reason: "quota_exhausted" };

    const response = await call();

    expect(response.status).toBe(429);
    expect(state.relayed).toBe(0);
  });

  it("opens no key of the person's for a run on Osirus's models", async () => {
    const response = await call();

    expect(response.status).toBe(200);
    expect(state.keysLoaded).toBe(0);
    expect(state.keysAtHand).toEqual([]);
    expect(state.touched).toEqual([]);
  });
});
