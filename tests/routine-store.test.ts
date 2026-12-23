import {
  afterAll,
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

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  owner: false,
  plan: "pro" as string,
}));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    holder.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    holder.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/gateway/owners", () => ({
  isOwnerUser: async () => holder.owner,
}));
vi.mock("../src/lib/billing/enforce", () => ({
  quotaEnforced: () => true,
  quotaStatusFor: async () => ({ plan: holder.plan }),
}));

const store = await import("../src/lib/agents/routine-store");
const { dueAutomations, listAutomations } =
  await import("../src/lib/automations/store");
const { unreadBotMessages, notify, listNotifications } =
  await import("../src/lib/product/notifications");

let db: TestDatabase;
let me: TestIdentity;
let bot: string;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);

afterAll(async () => {
  await db?.close();
});

async function newBot(owner: TestIdentity, name = "Mia") {
  const [row] = await db.raw<{ id: string }>(
    `insert into osirus.agents
       (organization_id, workspace_id, name, system_prompt, model_id, created_by)
     values ($1, $2, $3, 'Du hilfst.', 'auto', $4) returning id`,
    [owner.organizationId, owner.workspaceId, name, owner.userId],
  );
  return row!.id;
}

beforeEach(async () => {
  holder.owner = false;
  holder.plan = "pro";
  me = await db.seedTenant("routine");
  bot = await newBot(me);
});

const daily = {
  cadence: "daily" as const,
  time: "07:30",
  timeZone: "Europe/Berlin",
};

async function newRoutine(
  change: Partial<Parameters<typeof store.createRoutine>[2]> = {},
) {
  const result = await store.createRoutine(me, bot, {
    name: "Morgen-Briefing",
    objective: "Lies meine Mails.",
    schedule: daily,
    web: false,
    ...change,
  });
  if ("refused" in result) throw new Error(result.refused);
  return result.routine;
}

/** Its planned time was `ago` ago. */
async function makeDue(id: string, ago = "1 second") {
  await db.raw(
    `update osirus.automations
        set next_run_at = date_trunc('milliseconds', now() - $2::interval)
      where id = $1`,
    [id, ago],
  );
}

const messages = (sessionId: string) =>
  db.raw<{ content: string }>(
    "select content from osirus.messages where session_id = $1",
    [sessionId],
  );

const row = async (id: string) =>
  (
    await db.raw<{
      next_run_at: Date;
      last_status: string | null;
      session_id: string | null;
    }>(
      "select next_run_at, last_status, session_id from osirus.automations where id = $1",
      [id],
    )
  )[0];

async function claimed(id: string) {
  const result = await store.claimRoutine(id);
  if (result.kind !== "claimed") throw new Error(result.kind);
  return result.claim;
}

describe("one message per planned time", () => {
  it("gives a due routine to one of two workers that ask at once", async () => {
    const routine = await newRoutine();
    await makeDue(routine.id);

    const results = await Promise.all([
      store.claimRoutine(routine.id),
      store.claimRoutine(routine.id),
    ]);

    expect(results.map((result) => result.kind).sort()).toEqual([
      "claimed",
      "wait",
    ]);
  });

  it("writes one message when a slow worker finishes after its successor", async () => {
    const routine = await newRoutine();
    await makeDue(routine.id);
    const slow = await claimed(routine.id);
    await db.raw(
      "update osirus.automations set run_lease_until = now() - interval '1 minute' where id = $1",
      [routine.id],
    );
    const next = await claimed(routine.id);

    const second = await store.settleWithMessage(next, {
      content: "von der zweiten",
      metadata: {},
    });
    const late = await store.settleWithMessage(slow, {
      content: "von der ersten",
      metadata: {},
    });

    expect(late).toBeNull();
    expect(await messages(second!.sessionId)).toEqual([
      { content: "von der zweiten" },
    ]);
  });

  it("does not start the same time again once it is settled", async () => {
    const routine = await newRoutine();
    await makeDue(routine.id);
    await store.settleWithMessage(await claimed(routine.id), {
      content: "Guten Morgen",
      metadata: {},
    });

    expect((await store.claimRoutine(routine.id)).kind).toBe("none");
    expect((await row(routine.id))!.next_run_at.getTime()).toBeGreaterThan(
      Date.now(),
    );
  });

  it("gives up on a time after two attempts that never ended", async () => {
    const routine = await newRoutine();
    await makeDue(routine.id);
    for (let attempt = 0; attempt < store.MAX_ATTEMPTS; attempt += 1) {
      await claimed(routine.id);
      await db.raw(
        "update osirus.automations set run_lease_until = now() - interval '1 minute' where id = $1",
        [routine.id],
      );
    }

    const result = await store.claimRoutine(routine.id);

    expect(result.kind).toBe("spent");
    if (result.kind !== "spent") return;
    expect(await store.settleRoutine(result.claim, "failed")).toBe(true);
    expect((await store.claimRoutine(routine.id)).kind).toBe("none");
  });

  it("keeps a time the person chose while it was running", async () => {
    const routine = await newRoutine();
    await makeDue(routine.id);
    const claim = await claimed(routine.id);
    const changed = await store.updateRoutine(me, bot, routine.id, {
      schedule: { ...daily, time: "18:00" },
    });
    if (!changed || "refused" in changed) throw new Error("not changed");

    await store.settleWithMessage(claim, { content: "Fertig", metadata: {} });

    expect((await row(routine.id))!.next_run_at.toISOString()).toBe(
      changed.routine.nextRunAt,
    );
  });

  it("writes into the same thread the next day", async () => {
    const routine = await newRoutine();
    await makeDue(routine.id);
    const first = await store.settleWithMessage(await claimed(routine.id), {
      content: "Tag 1",
      metadata: {},
    });
    await makeDue(routine.id);
    const second = await store.settleWithMessage(await claimed(routine.id), {
      content: "Tag 2",
      metadata: {},
    });

    expect(second!.sessionId).toBe(first!.sessionId);
    expect(await messages(first!.sessionId)).toHaveLength(2);
  });

  it("starts a new thread when the person archived the old one", async () => {
    const routine = await newRoutine();
    await makeDue(routine.id);
    const first = await store.settleWithMessage(await claimed(routine.id), {
      content: "Tag 1",
      metadata: {},
    });
    await db.raw(
      "update osirus.sessions set archived_at = now() where id = $1",
      [first!.sessionId],
    );
    await makeDue(routine.id);
    const second = await store.settleWithMessage(await claimed(routine.id), {
      content: "Tag 2",
      metadata: {},
    });

    expect(second!.sessionId).not.toBe(first!.sessionId);
    expect(await messages(second!.sessionId)).toEqual([{ content: "Tag 2" }]);
  });
});

describe("a routine that must not run", () => {
  it("is not started while it is switched off", async () => {
    const routine = await newRoutine();
    await makeDue(routine.id);
    await store.updateRoutine(me, bot, routine.id, { enabled: false });

    expect((await store.claimRoutine(routine.id)).kind).toBe("none");
  });

  it("goes with its bot, also in the middle of a run", async () => {
    const routine = await newRoutine();
    await makeDue(routine.id);
    const claim = await claimed(routine.id);
    await db.raw("delete from osirus.agents where id = $1", [bot]);

    const saved = await store.settleWithMessage(claim, {
      content: "zu spät",
      metadata: {},
    });

    expect(saved).toBeNull();
    expect(await row(routine.id)).toBeUndefined();
  });

  it("gets no wake-up from the daily cron", async () => {
    const wanted = await newRoutine();
    const off = await newRoutine({ name: "Aus" });
    const later = await newRoutine({ name: "Später" });
    await makeDue(wanted.id);
    await makeDue(off.id);
    await makeDue(later.id, "-3 days");
    await store.updateRoutine(me, bot, off.id, { enabled: false });

    const planned = await store.routinesDueBy(
      new Date(Date.now() + 26 * 60 * 60 * 1000),
    );

    const mine = planned.filter((entry) =>
      [wanted.id, off.id, later.id].includes(entry.id),
    );
    expect(mine).toMatchObject([{ id: wanted.id, schedule: daily }]);
  });

  it("is never started as an ordinary automation", async () => {
    const routine = await newRoutine();
    await makeDue(routine.id);

    const due = await dueAutomations(100);

    expect(due.map((entry) => entry.id)).not.toContain(routine.id);
    expect(await listAutomations(me)).toEqual([]);
  });
});

describe("whose routines these are", () => {
  it("hides them from another member of the workspace", async () => {
    const routine = await newRoutine();
    const colleague = await db.seedTenant("colleague");
    await db.raw(
      `insert into osirus.organization_memberships (organization_id, user_id, role)
       values ($1, $2, 'owner')`,
      [me.organizationId, colleague.userId],
    );
    await db.raw(
      `insert into osirus.workspace_memberships
         (workspace_id, organization_id, user_id, role)
       values ($1, $2, $3, 'owner')`,
      [me.workspaceId, me.organizationId, colleague.userId],
    );

    const seen = await db.queryAs(
      colleague.userId,
      "select id from osirus.automations where id = $1",
      [routine.id],
    );
    const deleted = await db.queryAs(
      colleague.userId,
      "delete from osirus.automations where id = $1 returning id",
      [routine.id],
    );

    expect([seen, deleted]).toEqual([[], []]);
  });

  it("refuses a routine for a bot of another workspace", async () => {
    const stranger = await db.seedTenant("stranger");
    const theirBot = await newBot(stranger);

    await expect(
      store.createRoutine(me, theirBot, {
        name: "Fremd",
        objective: "Lies mit.",
        schedule: daily,
        web: false,
      }),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("what the plan allows", () => {
  it("stops at the plan's number of routines", async () => {
    holder.plan = "free";
    await newRoutine();

    const second = await store.createRoutine(me, bot, {
      name: "Noch eine",
      objective: "Lies meine Mails.",
      schedule: daily,
      web: false,
    });

    expect(second).toEqual({ refused: "limit" });
  });

  it("offers hourly routines from Pro on", async () => {
    holder.plan = "free";

    const result = await store.createRoutine(me, bot, {
      name: "Posteingang",
      objective: "Lies meine Mails.",
      schedule: { ...daily, cadence: "hourly" },
      web: false,
    });

    expect(result).toEqual({ refused: "hourly" });
  });
});

describe("what the person sees", () => {
  it("shows one unread message at the bot and links its thread", async () => {
    const routine = await newRoutine();
    await makeDue(routine.id);
    const saved = await store.settleWithMessage(await claimed(routine.id), {
      content: "Guten Morgen",
      metadata: {},
    });
    await notify(me, {
      kind: "bot_message",
      title: "Mia hat dir geschrieben",
      dedupeKey: "routine:1",
      automationId: routine.id,
    });

    const unread = await unreadBotMessages(me);
    const [entry] = await listNotifications(me);

    expect(unread.get(bot)).toMatchObject({ sessionId: saved!.sessionId });
    expect(entry).toMatchObject({
      kind: "bot_message",
      botId: bot,
      sessionId: saved!.sessionId,
      sessionSurface: "bot",
    });
  });
});
