import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// What starts a routine at its time: one delayed message per planned time,
// and the daily cron for later times and lost messages.

const world = vi.hoisted(() => ({
  sent: [] as Array<{
    topic: string;
    payload: unknown;
    options: {
      delaySeconds: number;
      retentionSeconds: number;
      idempotencyKey: string;
    };
  }>,
  broken: false,
  due: [] as Array<{ id: string; at: Date }>,
  next: null as Date | null,
  outcome: { kind: "done", status: "completed" } as unknown,
  worked: [] as string[],
  handler: null as null | ((message: unknown) => Promise<void>),
  retry: null as null | ((error: unknown) => unknown),
}));

vi.mock("@vercel/queue", () => ({
  Queue: class {
    async send(topic: string, payload: unknown, options: never) {
      if (world.broken) throw new Error("queue down");
      world.sent.push({ topic, payload, options });
    }
    handleCallback(
      handler: (message: unknown) => Promise<void>,
      options: { retry: (error: unknown) => unknown },
    ) {
      world.handler = handler;
      world.retry = options.retry;
      return async () => new Response(null, { status: 204 });
    }
  },
}));
vi.mock("../src/lib/agents/routine-store", () => ({
  nextPlanned: async () => world.next,
  routinesDueBy: async () => world.due,
}));
vi.mock("../src/lib/agents/routine-run", () => ({
  workRoutine: async (id: string) => {
    world.worked.push(id);
    return world.outcome;
  },
}));

const { armRoutines, wakeRoutine } =
  await import("../src/lib/agents/routine-wake");
const { POST } = await import("../src/app/api/queues/bot-routines/route");

const ROUTINE = "00000000-0000-4000-8000-00000000000a";
const now = new Date("2027-01-04T06:00:00.000Z");
const inHours = (hours: number) =>
  new Date(now.getTime() + hours * 60 * 60 * 1000);

beforeEach(() => {
  vi.stubEnv("VERCEL", "1");
  world.sent = [];
  world.broken = false;
  world.due = [];
  world.next = null;
  world.worked = [];
});
afterEach(() => vi.unstubAllEnvs());

describe("a wake-up", () => {
  it("is delivered at the planned time and carries only the routine", async () => {
    expect(await wakeRoutine(ROUTINE, inHours(1.5), { now })).toBe(true);

    expect(world.sent).toMatchObject([
      {
        topic: "bot-routines",
        payload: { routineId: ROUTINE },
        options: { delaySeconds: 5_400 },
      },
    ]);
  });

  it("is the same message when the same time is planned twice", async () => {
    await wakeRoutine(ROUTINE, inHours(1), { now });
    await wakeRoutine(ROUTINE, inHours(1), { now });

    const [first, second] = world.sent.map(
      (entry) => entry.options.idempotencyKey,
    );
    expect(second).toBe(first);
  });

  it("comes at once for a time that has passed", async () => {
    await wakeRoutine(ROUTINE, inHours(-1), { now });

    expect(world.sent[0]!.options.delaySeconds).toBe(0);
  });

  it("is left to the daily cron for a time days away", async () => {
    expect(await wakeRoutine(ROUTINE, inHours(48), { now })).toBe(false);
    expect(world.sent).toEqual([]);
  });

  it("does not break the request when the queue is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    world.broken = true;

    expect(await wakeRoutine(ROUTINE, inHours(1), { now })).toBe(false);
  });

  it("is not sent outside the platform", async () => {
    vi.stubEnv("VERCEL", "");

    expect(await wakeRoutine(ROUTINE, inHours(1), { now })).toBe(false);
    expect(world.sent).toEqual([]);
  });
});

describe("the daily cron", () => {
  it("sends again for a time whose first message may be lost", async () => {
    await wakeRoutine(ROUTINE, inHours(3), { now });
    world.due = [{ id: ROUTINE, at: inHours(3) }];

    expect(await armRoutines(now)).toBe(1);

    const keys = world.sent.map((entry) => entry.options.idempotencyKey);
    expect(new Set(keys).size).toBe(2);
  });
});

describe("what a delivered message does", () => {
  beforeEach(async () => {
    await POST(new Request("https://osirus.test/api/queues/bot-routines"));
  });

  it("runs the routine and plans the next wake-up", async () => {
    world.outcome = { kind: "done", status: "completed" };
    world.next = new Date(Date.now() + 60 * 60 * 1000);

    await world.handler!({ routineId: ROUTINE });

    expect(world.worked).toEqual([ROUTINE]);
    expect(world.sent).toHaveLength(1);
  });

  it("comes back later when the routine asks for it", async () => {
    world.outcome = { kind: "again", seconds: 180 };

    const error = await world.handler!({ routineId: ROUTINE })
      .then(() => null)
      .catch((reason: unknown) => reason);

    expect(world.retry!(error)).toEqual({ afterSeconds: 180 });
    expect(world.sent).toEqual([]);
  });

  it("ignores what is not a routine's id", async () => {
    await world.handler!({ routineId: "x' or 1=1" });
    await world.handler!(null);

    expect(world.worked).toEqual([]);
  });
});
