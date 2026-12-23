import { beforeEach, describe, expect, it, vi } from "vitest";

// The routines API of a bot: only for the person who can reach the bot, with
// a wake-up for every new time and a plain reason when a plan says no.

const world = vi.hoisted(() => ({
  bot: { id: "bot" } as unknown,
  created: { refused: "limit" } as unknown,
  updated: null as unknown,
  planned: null as unknown,
  wakes: true,
  woken: [] as string[],
  changes: [] as unknown[],
}));

const json = (body: unknown, status = 200) => Response.json(body, { status });
vi.mock("@/lib/product/api", () => ({
  json,
  guardRead: async () => ({ ok: true, identity: { userId: "me" } }),
  guardAction: async () => ({ ok: true, identity: { userId: "me" } }),
  guardWrite: async (
    request: Request,
    options: {
      schema: {
        safeParse: (value: unknown) => { success: boolean; data?: unknown };
      };
    },
  ) => {
    const parsed = options.schema.safeParse(await request.json());
    return parsed.success
      ? { ok: true, identity: { userId: "me" }, body: parsed.data }
      : { ok: false, response: json({ error: "invalid" }, 400) };
  },
}));
vi.mock("@/lib/agents/store", () => ({ getAgent: async () => world.bot }));
vi.mock("@/lib/gateway/threads", () => ({
  isUuid: (value: string) => value.length === 36,
}));
vi.mock("@/lib/agents/routine-wake", () => ({
  wakeRoutine: async (routine: { id: string }) => {
    world.woken.push(routine.id);
    return world.wakes;
  },
}));
vi.mock("@/lib/agents/routine-store", () => ({
  listRoutines: async () => [],
  routineAllowance: async () => ({ routines: 1, hourly: false, used: 0 }),
  createRoutine: async () => world.created,
  updateRoutine: async (...args: unknown[]) => {
    world.changes.push(args[3]);
    return world.updated;
  },
  planRoutineNow: async () => world.planned,
  deleteRoutine: async () => false,
}));

const list = await import("../src/app/api/agents/[agentId]/routines/route");
const one =
  await import("../src/app/api/agents/[agentId]/routines/[routineId]/route");

const agentId = "00000000-0000-4000-8000-0000000000b0";
const routineId = "00000000-0000-4000-8000-0000000000a0";
const schedule = {
  cadence: "daily",
  time: "07:30",
  timeZone: "Europe/Berlin",
};
const routine = {
  id: routineId,
  nextRunAt: "2027-01-05T06:30:00.000Z",
  schedule,
};
const send = (body?: unknown) =>
  new Request("https://osirus.test/", {
    method: "POST",
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const forBot = { params: Promise.resolve({ agentId }) };
const forRoutine = { params: Promise.resolve({ agentId, routineId }) };
const valid = { name: "Briefing", objective: "Lies.", web: false, schedule };

beforeEach(() => {
  world.bot = { id: agentId };
  world.created = { routine };
  world.updated = { routine };
  world.planned = routine;
  world.wakes = true;
  world.woken = [];
  world.changes = [];
});

describe("creating a routine", () => {
  it("plans its first wake-up", async () => {
    const response = await list.POST(send(valid), forBot);

    expect(response.status).toBe(201);
    expect(world.woken).toEqual([routineId]);
  });

  it("says in plain words that the plan has no room left", async () => {
    world.created = { refused: "limit" };

    const response = await list.POST(send(valid), forBot);

    expect(response.status).toBe(403);
    expect((await response.json()).message).toContain("in deinem Plan");
    expect(world.woken).toEqual([]);
  });

  it("is not possible for a bot the person cannot reach", async () => {
    world.bot = null;

    expect((await list.POST(send(valid), forBot)).status).toBe(404);
    expect((await list.GET(send(), forBot)).status).toBe(404);
  });

  it.each([
    ["a time that does not exist", { ...schedule, time: "25:00" }],
    ["a time zone that does not exist", { ...schedule, timeZone: "Mars/Base" }],
    ["a week without a day", { ...schedule, cadence: "weekly" }],
  ])("refuses %s", async (_, wrong) => {
    const response = await list.POST(
      send({ ...valid, schedule: wrong }),
      forBot,
    );

    expect(response.status).toBe(400);
  });
});

describe("trying a routine out", () => {
  it("starts it", async () => {
    expect((await one.POST(send(), forRoutine)).status).toBe(202);
    expect(world.woken).toEqual([routineId]);
  });

  it("says so while it is running", async () => {
    world.planned = "running";

    expect((await one.POST(send(), forRoutine)).status).toBe(409);
    expect(world.woken).toEqual([]);
  });

  it("keeps the regular time when it could not be started", async () => {
    world.wakes = false;

    expect((await one.POST(send(), forRoutine)).status).toBe(503);
    expect(world.changes).toEqual([{ schedule }]);
  });
});

it("a routine that is gone is reported as gone", async () => {
  world.updated = null;

  expect((await one.PATCH(send({ enabled: false }), forRoutine)).status).toBe(
    404,
  );
  expect((await one.DELETE(send(), forRoutine)).status).toBe(404);
});
