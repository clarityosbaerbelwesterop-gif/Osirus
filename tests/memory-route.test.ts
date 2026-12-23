import { beforeEach, describe, expect, it, vi } from "vitest";

// The memory API of a bot: what the drawer reads, and what it may change.

const BOT = "11111111-1111-4111-8111-111111111111";
const FACT = "22222222-2222-4222-8222-222222222222";

const world = vi.hoisted(() => ({
  bot: { id: "bot" } as unknown,
  changed: null as unknown,
  forgotten: true,
  calls: [] as unknown[][],
}));

vi.mock("@/lib/product/api", () => {
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const allowed = async () => ({ ok: true, identity: { userId: "me" } });
  return {
    json,
    guardRead: allowed,
    guardAction: allowed,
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
  };
});
vi.mock("@/lib/agents/store", () => ({ getAgent: async () => world.bot }));
vi.mock("@/lib/gateway/threads", () => ({
  isUuid: (value: string) => value.length === 36,
}));
vi.mock("@/lib/agents/projects", () => ({ botNote: async () => "Per Du." }));
vi.mock("@/lib/agents/memory-store", () => {
  const log =
    (name: string, result: () => unknown) =>
    async (_: unknown, ...rest: unknown[]) => {
      world.calls.push([name, ...rest]);
      return result();
    };
  return {
    listMemories: async () => [{ id: FACT, fact: "Mag Tee." }],
    isRemembering: async () => true,
    memoryOffered: async () => true,
    setRemembering: log("setRemembering", () => undefined),
    forgetEverything: log("forgetEverything", () => undefined),
    changeFact: log("changeFact", () => world.changed),
    forgetFact: log("forgetFact", () => world.forgotten),
  };
});

const all = await import("../src/app/api/agents/[agentId]/memories/route");
const one =
  await import("../src/app/api/agents/[agentId]/memories/[memoryId]/route");

const request = (body?: unknown) =>
  new Request("https://osirus.test/api", {
    method: "PATCH",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const at = (agentId = BOT, memoryId = FACT) => ({
  params: Promise.resolve({ agentId, memoryId }),
});

beforeEach(() => {
  Object.assign(world, {
    bot: { id: "bot" },
    changed: { id: FACT, fact: "Mag Kaffee." },
    forgotten: true,
    calls: [],
  });
});

describe("the memory of a bot", () => {
  it("shows the note, the facts and the switch", async () => {
    const response = await all.GET(request(), at());
    expect(await response.json()).toEqual({
      note: "Per Du.",
      memories: [{ id: FACT, fact: "Mag Tee." }],
      remembering: true,
      offered: true,
    });
  });

  it("does not exist for a bot the person cannot reach", async () => {
    world.bot = null;
    expect((await all.GET(request(), at())).status).toBe(404);
    expect(
      (await all.PATCH(request({ remembering: false }), at())).status,
    ).toBe(404);
    expect(world.calls).toEqual([]);
  });

  it("switches remembering off and forgets everything", async () => {
    await all.PATCH(request({ remembering: false }), at());
    await all.DELETE(request(), at());
    expect(world.calls).toEqual([
      ["setRemembering", BOT, false],
      ["forgetEverything", BOT],
    ]);
  });
});

describe("one fact", () => {
  it("is saved on one line", async () => {
    const response = await one.PATCH(
      request({ fact: "  Mag\n Kaffee. " }),
      at(),
    );
    expect(response.status).toBe(200);
    expect(world.calls).toEqual([["changeFact", BOT, FACT, "Mag Kaffee."]]);
  });

  it.each(["Die PIN ist 4711.", "Hat Diabetes."])(
    "is not turned into something that is never kept: %s",
    async (fact) => {
      const response = await one.PATCH(request({ fact }), at());
      expect(response.status).toBe(422);
      expect(world.calls).toEqual([]);
    },
  );

  it.each(["", "   ", "x".repeat(301)])(
    "needs 1 to 300 characters",
    async (fact) => {
      expect((await one.PATCH(request({ fact }), at())).status).toBe(400);
    },
  );

  it("says when it is there already or gone", async () => {
    world.changed = "known";
    expect((await one.PATCH(request({ fact: "Mag Tee." }), at())).status).toBe(
      409,
    );
    world.changed = null;
    expect((await one.PATCH(request({ fact: "Mag Tee." }), at())).status).toBe(
      404,
    );
    world.forgotten = false;
    expect((await one.DELETE(request(), at())).status).toBe(404);
  });
});
