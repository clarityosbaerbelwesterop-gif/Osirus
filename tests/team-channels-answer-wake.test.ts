import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// How the AI gets to a question from a team's channel: through the queue and
// the hourly call of the bots' routines, without getting in their way, and
// where no queue delivers, right after the request.

const world = vi.hoisted(() => ({
  due: [] as string[],
  broken: false,
  queueDown: false,
  sent: [] as Array<{ topic: string; payload: unknown; key?: string }>,
  worked: [] as string[],
  outcomes: [] as Array<{ kind: string; seconds?: number }>,
  afterwards: [] as Array<() => Promise<void>>,
  handler: null as null | ((message: unknown) => Promise<void>),
}));

const settings = vi.hoisted(() => ({
  OSIRUS_SCHEDULER_SECRET: "hourly-secret" as string | undefined,
}));
vi.mock("@/lib/env", () => ({ env: settings }));
vi.mock("next/server", () => ({
  after: (work: () => Promise<void>) => world.afterwards.push(work),
}));
vi.mock("@vercel/queue", () => ({
  QueueClient: class {
    async send(
      topic: string,
      payload: unknown,
      options: { idempotencyKey?: string },
    ) {
      if (world.queueDown) throw new Error("queue down");
      world.sent.push({ topic, payload, key: options.idempotencyKey });
    }
    handleCallback(handler: (message: unknown) => Promise<void>) {
      world.handler = handler;
      return async () => new Response(null, { status: 204 });
    }
  },
}));
vi.mock("../src/lib/agents/routine-store", () => ({
  routinesDueBy: async () => [],
}));
vi.mock("../src/lib/agents/routine-run", () => ({ workRoutine: vi.fn() }));
vi.mock("../src/lib/teams/cover-store", () => ({
  dueCovers: async () => ["00000000-0000-4000-8000-00000000000b"],
}));
vi.mock("../src/lib/teams/answer-store", () => ({
  dueAnswers: async () => {
    if (world.broken) throw new Error("database down");
    return world.due;
  },
}));
vi.mock("../src/lib/teams/answer-run", () => ({
  workAnswers: async (askerId: string) => {
    world.worked.push(askerId);
    return world.outcomes.shift() ?? { kind: "done" };
  },
}));

const { POST } = await import("../src/app/api/queues/bot-routines/route");
const { GET } = await import("../src/app/api/scheduler/routines/route");
const { armAnswers, startAnswers } =
  await import("../src/lib/teams/answer-wake");

const LEA = "00000000-0000-4000-8000-00000000000a";
const MIA = "00000000-0000-4000-8000-00000000000c";

const hourly = () =>
  GET(
    new Request("https://osirus.test/api/scheduler/routines", {
      headers: { authorization: "Bearer hourly-secret" },
    }),
  );

beforeEach(() => {
  vi.stubEnv("VERCEL", "1");
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  Object.assign(world, {
    due: [],
    broken: false,
    queueDown: false,
    sent: [],
    worked: [],
    outcomes: [],
    afterwards: [],
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const messages = () => world.sent.map((one) => one.payload);

describe("the hourly call", () => {
  it("starts what is still to be answered, once for each person and hour", async () => {
    world.due = [LEA, MIA];

    expect((await hourly()).status).toBe(200);
    const again = await armAnswers();

    expect(messages()).toContainEqual({ askerId: LEA });
    expect(messages()).toContainEqual({ askerId: MIA });
    expect(again).toBe(2);
    const keys = world.sent
      .filter((one) => "askerId" in (one.payload as object))
      .map((one) => one.key);
    expect(new Set(keys).size).toBe(2);
  });

  it("goes on with the rest when the questions cannot be read", async () => {
    world.broken = true;

    const response = await hourly();

    expect(response.status).toBe(200);
    expect(messages()).toEqual([
      { absenceId: "00000000-0000-4000-8000-00000000000b" },
    ]);
  });
});

describe("a message on the queue", () => {
  it("leads to the questions of the person it names, and comes back when there is more to do", async () => {
    await POST(new Request("https://osirus.test/", { method: "POST" }));
    const deliver = world.handler!;

    await deliver({ askerId: LEA });
    expect(world.worked).toEqual([LEA]);
    for (const nonsense of [{ askerId: "1 or 1=1" }, { askerId: 5 }, {}])
      await deliver(nonsense);
    expect(world.worked).toEqual([LEA]);

    world.outcomes = [{ kind: "again", seconds: 21 }];
    await expect(deliver({ askerId: LEA })).rejects.toMatchObject({
      seconds: 21,
    });
  });
});

describe("right after a question", () => {
  /** What a route leaves to be done once its response is out. */
  const afterwards = () => world.afterwards.splice(0)[0]!();

  it("goes on the queue, and is not answered twice", async () => {
    startAnswers(LEA);
    await afterwards();

    expect(messages()).toEqual([{ askerId: LEA }]);
    expect(world.worked).toEqual([]);
  });

  it("is sent again for the next question", async () => {
    startAnswers(LEA);
    await afterwards();
    startAnswers(LEA);
    await afterwards();

    expect(new Set(world.sent.map((one) => one.key)).size).toBe(2);
  });

  it("is answered at once where no queue delivers, a second try included", async () => {
    vi.stubEnv("VERCEL", "");
    vi.useFakeTimers();
    world.outcomes = [{ kind: "again", seconds: 21 }, { kind: "done" }];

    startAnswers(LEA);
    const work = afterwards();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(world.worked).toEqual([LEA]);
    await vi.advanceTimersByTimeAsync(1_000);
    await work;

    expect(world.worked).toEqual([LEA, LEA]);
    expect(world.sent).toEqual([]);
  });

  it("is answered at once as well when the queue takes nothing", async () => {
    world.queueDown = true;

    startAnswers(LEA);
    await afterwards();

    expect(world.worked).toEqual([LEA]);
  });
});
