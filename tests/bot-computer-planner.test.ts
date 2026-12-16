import { beforeEach, describe, expect, it, vi } from "vitest";

// The bot computer's planner: a model that does not follow the format does
// not end the plan; the next model gets the question. A clear "no command"
// is respected.

const replies = vi.hoisted(() => ({
  queue: [] as Array<string | Error>,
  calls: [] as Array<{ maxTokens?: number; signal?: AbortSignal }>,
  recorded: [] as Array<{ status?: string; errorCode?: string }>,
}));

vi.mock("../src/lib/gateway/bot-request", () => ({
  completeBot: async (
    _userId: string,
    call: {
      maxTokens?: number;
      signal?: AbortSignal;
    },
  ) => {
    replies.calls.push(call);
    const next = replies.queue.shift();
    if (next instanceof Error) throw next;
    return { text: next ?? "", usage: {} };
  },
}));
vi.mock("../src/lib/gateway/usage", () => ({
  recordGatewayCall: async (input: { status?: string; errorCode?: string }) => {
    replies.recorded.push({ status: input.status, errorCode: input.errorCode });
  },
  estimateTokens: () => 1,
}));

const models = [
  { ref: "a:weak", provider: "a" },
  { ref: "b:strong", provider: "b" },
] as never;

// Production 2026-11-25: two free models of one provider, both rate limited.
const limited = [
  { ref: "uno:beam", provider: "uno" },
  { ref: "uno:agnes", provider: "uno" },
  { ref: "uno:third", provider: "uno" },
  { ref: "nv:llama", provider: "nv" },
] as never;

async function plan(list: never = models, deadline?: number) {
  const { modelPlanner } = await import("../src/lib/agents/bot-computer");
  return modelPlanner({
    identity: {} as never,
    sessionId: "s",
    models: list,
    botName: "Rechner",
    message: "Rechne mit Python auf deinem Computer 2 hoch 64 aus",
  })([], deadline === undefined ? undefined : { deadline });
}

beforeEach(() => {
  replies.queue = [];
  replies.calls = [];
  replies.recorded = [];
  vi.spyOn(console, "info").mockImplementation(() => undefined);
});

describe("the bot computer's planner", () => {
  it("asks the next model when one answers in prose", async () => {
    replies.queue = [
      "2 hoch 64 ist 18446744073709551616.",
      '{"command": "python3 -c \\"print(2**64)\\"", "reason": "Rechnet"}',
    ];
    expect(await plan()).toEqual({
      command: 'python3 -c "print(2**64)"',
      reason: "Rechnet",
    });
    expect(replies.recorded.map((row) => row.status)).toEqual([
      "failed",
      "completed",
    ]);
    expect(replies.recorded[0]?.errorCode).toBe("invalid_json");
  });

  it("stops after two unusable plans instead of asking every model", async () => {
    replies.queue = [
      "prosa",
      "auch prosa",
      '{"command": "echo 1", "reason": ""}',
    ];
    const many = [
      { ref: "a:1", provider: "a" },
      { ref: "b:2", provider: "b" },
      { ref: "c:3", provider: "c" },
    ] as never;
    expect(await plan(many)).toBeNull();
    expect(replies.calls).toHaveLength(2);
    expect(replies.recorded.every((row) => row.status === "failed")).toBe(true);
  });

  it("asks the next model when one fails", async () => {
    replies.queue = [
      Object.assign(new Error("busy"), { code: "rate_limited" }),
      '{"command": "echo 1", "reason": ""}',
    ];
    expect((await plan())?.command).toBe("echo 1");
  });

  it("leaves a rate-limited provider and asks another one", async () => {
    replies.queue = [
      Object.assign(new Error("429"), { code: "rate_limited" }),
      '{"command": "python3 -c \\"print(2**64)\\"", "reason": ""}',
    ];
    // The second reply comes from nv:llama; uno's other models are skipped.
    expect((await plan(limited))?.command).toBe('python3 -c "print(2**64)"');
    expect(replies.queue).toEqual([]);
  });

  it("respects a clear decline", async () => {
    replies.queue = ['{"command": null, "reason": "Kein Computer nötig"}'];
    expect(await plan()).toBeNull();
    expect(replies.queue).toEqual([]);
  });

  // Owner's request 2026-11-30: enough capacity for every bot. A command
  // that writes a whole program (a heredoc) needs room; 900 tokens cut it.
  it("gives a model room for a whole program", async () => {
    replies.queue = ['{"command": "echo 1", "reason": ""}'];
    await plan();
    expect(replies.calls[0]!.maxTokens).toBeGreaterThanOrEqual(3_000);
  });

  it("asks nothing when the computer phase is over, and no call outlives it", async () => {
    replies.queue = ['{"command": "echo 1", "reason": ""}'];
    expect(await plan(models, Date.now() + 1_000)).toBeNull();
    expect(replies.calls).toHaveLength(0);
    // With time left, the call carries a signal that ends with the phase.
    replies.queue = ['{"command": "echo 1", "reason": ""}'];
    await plan(models, Date.now() + 4_000);
    const signal = replies.calls[0]!.signal!;
    expect(signal.aborted).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 4_300));
    expect(signal.aborted).toBe(true);
  }, 10_000);

  it("tells the planner that an explicit request needs a command", async () => {
    const { computerPlanMessages } =
      await import("../src/lib/agents/bot-computer-plan");
    const [system] = computerPlanMessages({
      botName: "R",
      message: "x",
      steps: [],
    });
    expect(system!.content).toMatch(/you must give a command/);
  });
});
