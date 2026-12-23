import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// What starts a routine at its time: one delayed message for each planned time
// ahead. The hourly call and the daily cron send them; a run never plans
// the next one, because a message stays with the version that sent it.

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
  due: [] as unknown[],
  outcome: { kind: "done", status: "completed" } as unknown,
  worked: [] as string[],
  handler: null as null | ((message: unknown) => Promise<void>),
  retry: null as null | ((error: unknown) => unknown),
}));

const settings = vi.hoisted(() => ({
  OSIRUS_SCHEDULER_SECRET: undefined as string | undefined,
}));
vi.mock("@/lib/env", () => ({ env: settings }));
vi.mock("@vercel/queue", () => ({
  QueueClient: class {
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
  routinesDueBy: async () => world.due,
}));
vi.mock("../src/lib/agents/routine-run", () => ({
  workRoutine: async (id: string) => {
    world.worked.push(id);
    return world.outcome;
  },
}));

const { ROUTINE_TOPIC, armRoutines, wakeRoutine } =
  await import("../src/lib/agents/routine-wake");
const { POST } = await import("../src/app/api/queues/bot-routines/route");
const { GET } = await import("../src/app/api/scheduler/routines/route");

const ROUTINE = "00000000-0000-4000-8000-00000000000a";
// Monday, 7:00 in Berlin.
const now = new Date("2027-01-04T06:00:00.000Z");
const daily = (nextRunAt: string) => ({
  id: ROUTINE,
  nextRunAt,
  schedule: {
    cadence: "daily" as const,
    time: "07:30",
    timeZone: "Europe/Berlin",
  },
});
const today = "2027-01-04T06:30:00.000Z";
const delays = () => world.sent.map((entry) => entry.options.delaySeconds);

beforeEach(() => {
  vi.stubEnv("VERCEL", "1");
  settings.OSIRUS_SCHEDULER_SECRET = "hourly-secret";
  world.sent = [];
  world.broken = false;
  world.due = [];
  world.worked = [];
});
afterEach(() => vi.unstubAllEnvs());

describe("the wake-ups of a routine", () => {
  it("come at each planned time of the coming day and carry only the routine", async () => {
    expect(await wakeRoutine(daily(today), { now })).toBe(true);

    expect(delays()).toEqual([30 * 60, 24 * 60 * 60 + 30 * 60]);
    expect(world.sent[0]).toMatchObject({
      topic: "bot-routines",
      payload: { routineId: ROUTINE },
    });
  });

  it("cover every hour of an hourly routine without a run planning the next", async () => {
    const hourly = {
      ...daily("2027-01-04T07:00:00.000Z"),
      schedule: { ...daily(today).schedule, cadence: "hourly" as const },
    };

    await wakeRoutine(hourly, { now });

    // 8 to 20 o'clock today, 7, 8 and 9 o'clock tomorrow.
    expect(delays().map((seconds) => seconds / 3600)).toEqual([
      ...Array.from({ length: 13 }, (_, index) => index + 1),
      24,
      25,
      26,
    ]);
  });

  it("are the same messages when the same times are planned twice", async () => {
    await wakeRoutine(daily(today), { now });
    await wakeRoutine(daily(today), { now });

    const keys = world.sent.map((entry) => entry.options.idempotencyKey);
    expect(new Set(keys).size).toBe(keys.length / 2);
  });

  it("are sent anew by a new version, because the old one's go with it", async () => {
    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "dpl_old");
    await wakeRoutine(daily(today), { now });
    const old = world.sent.map((entry) => entry.options.idempotencyKey);
    world.sent = [];

    vi.stubEnv("VERCEL_DEPLOYMENT_ID", "dpl_new");
    await wakeRoutine(daily(today), { now });

    expect(world.sent).toHaveLength(old.length);
    for (const entry of world.sent)
      expect(old).not.toContain(entry.options.idempotencyKey);
  });

  it("start once and at once for times that have passed", async () => {
    await wakeRoutine(daily("2027-01-01T06:30:00.000Z"), { now });

    expect(delays()[0]).toBe(0);
    expect(delays().filter((seconds) => seconds === 0)).toHaveLength(1);
  });

  it("are left to the daily cron for a time days away", async () => {
    const later = daily("2027-01-06T06:30:00.000Z");

    expect(await wakeRoutine(later, { now })).toBe(false);
    expect(world.sent).toEqual([]);
  });

  it("do not break the request when the queue is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    world.broken = true;

    expect(await wakeRoutine(daily(today), { now })).toBe(false);
  });

  it("are not sent outside the platform", async () => {
    vi.stubEnv("VERCEL", "");

    expect(await wakeRoutine(daily(today), { now })).toBe(false);
    expect(world.sent).toEqual([]);
  });
});

describe("the daily cron", () => {
  it("sends again for times whose first message may be lost", async () => {
    await wakeRoutine(daily(today), { now });
    const before = new Set(
      world.sent.map((entry) => entry.options.idempotencyKey),
    );
    world.sent = [];
    world.due = [daily(today)];

    expect(await armRoutines(now)).toBe(1);

    expect(world.sent).toHaveLength(2);
    for (const entry of world.sent)
      expect(before.has(entry.options.idempotencyKey)).toBe(false);
  });
});

describe("what a delivered message does", () => {
  beforeEach(async () => {
    await POST(new Request("https://osirus.test/api/queues/bot-routines"));
  });

  it("runs the routine and leaves the next times to the live version", async () => {
    world.outcome = { kind: "done", status: "completed" };

    await world.handler!({ routineId: ROUTINE });

    expect(world.worked).toEqual([ROUTINE]);
    expect(world.sent).toEqual([]);
  });

  it("comes back later when the routine asks for it", async () => {
    world.outcome = { kind: "again", seconds: 180 };

    const error = await world.handler!({ routineId: ROUTINE })
      .then(() => null)
      .catch((reason: unknown) => reason);

    expect(world.retry!(error)).toEqual({ afterSeconds: 180 });
  });

  it("ignores what is not a routine's id", async () => {
    await world.handler!({ routineId: "x' or 1=1" });
    await world.handler!(null);

    expect(world.worked).toEqual([]);
  });
});

describe("the hourly call", () => {
  const call = (authorization?: string) =>
    GET(
      new Request("https://osirus.test/api/scheduler/routines", {
        headers: authorization ? { authorization } : {},
      }),
    );

  it("plans the next three hours", async () => {
    vi.useFakeTimers({ now });
    world.due = [daily(today)];

    const response = await call("Bearer hourly-secret");
    vi.useRealTimers();

    expect(await response.json()).toEqual({ armed: 1 });
    // Today's time, not tomorrow's: a later call plans that.
    expect(delays()).toEqual([30 * 60]);
  });

  it("does nothing without the secret", async () => {
    world.due = [daily(today)];

    expect((await call()).status).toBe(401);
    expect((await call("Bearer something-else")).status).toBe(401);
    expect(world.sent).toEqual([]);
  });

  it("stays closed while no secret is configured", async () => {
    settings.OSIRUS_SCHEDULER_SECRET = undefined;

    expect((await call("Bearer undefined")).status).toBe(401);
  });

  it("is set up in the platform's configuration, like the queue's topic", () => {
    const config = JSON.parse(readFileSync("vercel.json", "utf8"));

    expect(config.schedules["bot-routines-ahead"]).toEqual({
      schedule: "0 * * * *",
      path: "/api/scheduler/routines",
      requestMethod: "GET",
    });
    expect(
      config.functions["src/app/api/queues/bot-routines/route.ts"]
        .experimentalTriggers[0].topic,
    ).toBe(ROUTINE_TOPIC);
  });
});
