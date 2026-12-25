import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// How the platform starts the AI for absent members: through the queue and the
// hourly call of the bots' routines, without getting in their way.

const world = vi.hoisted(() => ({
  due: [] as string[],
  broken: false,
  sent: [] as Array<{ topic: string; payload: unknown }>,
  covers: [] as string[],
  routines: [] as string[],
  outcome: { kind: "done" } as { kind: string; seconds?: number },
  handler: null as null | ((message: unknown) => Promise<void>),
}));

const settings = vi.hoisted(() => ({
  OSIRUS_SCHEDULER_SECRET: undefined as string | undefined,
}));
vi.mock("@/lib/env", () => ({ env: settings }));
vi.mock("@vercel/queue", () => ({
  QueueClient: class {
    async send(topic: string, payload: unknown) {
      world.sent.push({ topic, payload });
    }
    handleCallback(handler: (message: unknown) => Promise<void>) {
      world.handler = handler;
      return async () => new Response(null, { status: 204 });
    }
  },
}));
const ROUTINE = "00000000-0000-4000-8000-00000000000a";
const ABSENCE = "00000000-0000-4000-8000-00000000000b";
vi.mock("../src/lib/agents/routine-store", () => ({
  routinesDueBy: async () => [
    {
      id: "00000000-0000-4000-8000-00000000000a",
      nextRunAt: new Date().toISOString(),
      schedule: { cadence: "daily", time: "07:30", timeZone: "Europe/Berlin" },
    },
  ],
}));
vi.mock("../src/lib/agents/routine-run", () => ({
  workRoutine: async (id: string) => {
    world.routines.push(id);
    return { kind: "done", status: "completed" };
  },
}));
vi.mock("../src/lib/teams/cover-store", () => ({
  dueCovers: async () => {
    if (world.broken) throw new Error("database down");
    return world.due;
  },
}));
vi.mock("../src/lib/teams/cover-run", () => ({
  workCover: async (id: string) => {
    world.covers.push(id);
    return world.outcome;
  },
}));

const { POST } = await import("../src/app/api/queues/bot-routines/route");
const { GET } = await import("../src/app/api/scheduler/routines/route");
const { wakeCover } = await import("../src/lib/teams/cover-wake");

const hourly = () =>
  GET(
    new Request("https://osirus.test/api/scheduler/routines", {
      headers: { authorization: "Bearer hourly-secret" },
    }),
  );

beforeEach(() => {
  vi.stubEnv("VERCEL", "1");
  settings.OSIRUS_SCHEDULER_SECRET = "hourly-secret";
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  Object.assign(world, {
    due: [],
    broken: false,
    sent: [],
    covers: [],
    routines: [],
    outcome: { kind: "done" },
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const messages = () => world.sent.map((one) => one.payload);

describe("the hourly call", () => {
  it("starts what is due for absent members along with the routines", async () => {
    world.due = [ABSENCE];

    const response = await hourly();

    expect(messages()).toContainEqual({ absenceId: ABSENCE });
    expect(messages()).toContainEqual({ routineId: ROUTINE });
    expect(((await response.json()) as { armed: number }).armed).toBe(2);
  });

  it("still starts the routines when the team's tasks cannot be read", async () => {
    world.broken = true;

    const response = await hourly();

    expect(response.status).toBe(200);
    expect(messages()).toEqual([{ routineId: ROUTINE }]);
  });
});

describe("a message on the queue", () => {
  it("leads to the work it names, and only that", async () => {
    await POST(new Request("https://osirus.test/", { method: "POST" }));
    const deliver = world.handler!;

    await deliver({ absenceId: ABSENCE });
    expect(world).toMatchObject({ covers: [ABSENCE], routines: [] });
    await deliver({ routineId: ROUTINE });
    expect(world).toMatchObject({ covers: [ABSENCE], routines: [ROUTINE] });
    for (const nonsense of [
      null,
      {},
      { absenceId: "1 or 1=1" },
      { id: ABSENCE },
    ])
      await deliver(nonsense);
    expect(world).toMatchObject({ covers: [ABSENCE], routines: [ROUTINE] });
  });

  it("comes back later when another worker is on it", async () => {
    await POST(new Request("https://osirus.test/", { method: "POST" }));
    world.outcome = { kind: "again", seconds: 120 };

    await expect(world.handler!({ absenceId: ABSENCE })).rejects.toMatchObject({
      seconds: 120,
    });
  });

  it("is sent only where the platform delivers it", async () => {
    vi.stubEnv("VERCEL", "");

    expect(await wakeCover(ABSENCE)).toBe(false);
    expect(world.sent).toEqual([]);
  });
});
