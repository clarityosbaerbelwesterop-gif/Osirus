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
import { MEMORY_LIMITS } from "../src/lib/agents/memories";
import type { GatewayModel } from "../src/lib/gateway/models";

// A bot's memory on a real database: whose it is, what is kept, and that
// nothing is asked or kept once the person said no.

const world = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  owner: true,
  reply: "" as string | Error,
  asked: [] as string[],
  booked: [] as string[],
  whileAsking: null as (() => Promise<void>) | null,
}));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) =>
    world.db!.queryAs(userId, text, params),
  querySystem: (text: string, params?: unknown[]) =>
    world.db!.querySystem(text, params),
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/gateway/owners", () => ({
  isOwnerUser: async () => world.owner,
}));
vi.mock("../src/lib/gateway/bot-request", () => ({
  completeBot: async (
    _: string,
    request: { ref: string; messages: Array<{ content: string }> },
  ) => {
    world.asked.push(request.messages.map((entry) => entry.content).join("\n"));
    await world.whileAsking?.();
    if (world.reply instanceof Error) throw world.reply;
    return { text: world.reply, usage: {} };
  },
}));
vi.mock("../src/lib/gateway/usage", async (original) => ({
  ...(await original<typeof import("../src/lib/gateway/usage")>()),
  recordGatewayCall: async (call: { model: { ref: string } }) => {
    world.booked.push(call.model.ref);
  },
}));

const store = await import("../src/lib/agents/memory-store");

const models = ["a", "b", "c"].map((ref) => ({ ref })) as GatewayModel[];
const says = (...facts: string[]) => JSON.stringify({ facts });

let db: TestDatabase;
let me: TestIdentity;
let bot: string;
let sessionId: string;
let messageId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  world.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});

async function newBot(owner: TestIdentity) {
  const [row] = await db.raw<{ id: string }>(
    `insert into osirus.agents
       (organization_id, workspace_id, name, system_prompt, model_id, created_by)
     values ($1, $2, 'Ada', 'Du hilfst.', 'auto', $3) returning id`,
    [owner.organizationId, owner.workspaceId, owner.userId],
  );
  return row!.id;
}

beforeEach(async () => {
  Object.assign(world, {
    owner: true,
    reply: says(),
    asked: [],
    booked: [],
    whileAsking: null,
  });
  delete process.env.OSIRUS_BOT_MEMORY;
  me = await db.seedTenant("memory");
  bot = await newBot(me);
  const [session] = await db.raw<{ id: string }>(
    `insert into osirus.sessions (organization_id, workspace_id, title, created_by, surface)
     values ($1, $2, 'Chat', $3, 'bot') returning id`,
    [me.organizationId, me.workspaceId, me.userId],
  );
  sessionId = session!.id;
  const [message] = await db.raw<{ id: string }>(
    `insert into osirus.messages (organization_id, workspace_id, session_id, role, content)
     values ($1, $2, $3, 'user', 'Ich mag Tee.') returning id`,
    [me.organizationId, me.workspaceId, sessionId],
  );
  messageId = message!.id;
});

const learn = (message = "Ich mag kurze Antworten, merk dir das.") =>
  store.learnFrom({
    identity: me,
    bot: { id: bot, name: "Ada" },
    sessionId,
    message,
    messageId,
    models,
  });
const facts = async (who = me, agent = bot) =>
  (await store.listMemories(who, agent)).map((memory) => memory.fact);

describe("learning from a message", () => {
  it("keeps the facts, with the message they came from, and books the call", async () => {
    world.reply = says("Mag kurze Antworten.");
    const saved = await learn();
    expect(saved).toEqual([
      { id: expect.any(String), fact: "Mag kurze Antworten." },
    ]);
    expect(await facts()).toEqual(["Mag kurze Antworten."]);
    expect(world.booked).toEqual(["a"]);
    const [row] = await db.raw<{ source_message_id: string }>(
      "select source_message_id from osirus.bot_memories where agent_id = $1",
      [bot],
    );
    expect(row?.source_message_id).toBe(messageId);
  });

  it("does not store forbidden categories, even when the model proposes them", async () => {
    world.reply = says(
      "Das Passwort ist Sommer2026.",
      "Hat Diabetes.",
      "Mag Tee.",
    );
    await learn();
    expect(await facts()).toEqual(["Mag Tee."]);
  });

  it("asks no model once remembering is off, and again when it is back on", async () => {
    world.reply = says("Mag Tee.");
    await store.setRemembering(me, bot, false);
    expect(await store.isRemembering(me, bot)).toBe(false);
    expect(await learn()).toEqual([]);
    expect(world.asked).toEqual([]);
    await store.setRemembering(me, bot, true);
    await learn();
    expect(await facts()).toEqual(["Mag Tee."]);
  });

  it("keeps nothing when the person switches it off while the model reads", async () => {
    world.reply = says("Mag Tee.");
    world.whileAsking = () => store.setRemembering(me, bot, false);
    expect(await learn()).toEqual([]);
    expect(await facts()).toEqual([]);
  });

  it("asks no model for a message without anything about the person", async () => {
    await learn("Was ist die Hauptstadt von Peru?");
    expect(world.asked).toEqual([]);
  });

  it("is only for owner sign-ins until it is opened to everyone", async () => {
    world.owner = false;
    world.reply = says("Mag Tee.");
    expect(await learn()).toEqual([]);
    expect(world.asked).toEqual([]);
    process.env.OSIRUS_BOT_MEMORY = "all";
    await learn();
    expect(await facts()).toEqual(["Mag Tee."]);
    process.env.OSIRUS_BOT_MEMORY = "off";
    expect(await store.recall(me, bot, "Tee?")).toBe("");
  });

  it("tries a second model and then gives up without an error", async () => {
    world.reply = new Error("provider down");
    await expect(learn()).resolves.toEqual([]);
    expect(world.asked).toHaveLength(2);
    expect(world.booked).toEqual([]);
  });

  it("keeps the newest 200 facts of a bot", async () => {
    await db.raw(
      `insert into osirus.bot_memories (workspace_id, user_id, agent_id, fact, created_at)
       select $1, $2, $3, 'Alter Fakt ' || n, now() - interval '1 day' * n
         from generate_series(1, ${MEMORY_LIMITS.perBot}) n`,
      [me.workspaceId, me.userId, bot],
    );
    world.reply = says("Mag Tee.");
    await learn();
    const all = await facts();
    expect(all).toHaveLength(MEMORY_LIMITS.perBot);
    expect(all[0]).toBe("Mag Tee.");
    expect(all).not.toContain(`Alter Fakt ${MEMORY_LIMITS.perBot}`);
  });
});

describe("using, changing and forgetting", () => {
  const keep = (...list: string[]) => store.keepFacts(me, bot, list, null);

  it("puts the facts into the prompt and a deleted one is gone at once", async () => {
    const [tea] = await keep("Mag Tee.", "Wohnt in Kiel.");
    expect(await store.recall(me, bot, "Hallo")).toContain("- Mag Tee.");
    expect(await store.forgetFact(me, bot, tea!.id)).toBe(true);
    const text = await store.recall(me, bot, "Hallo");
    expect(text).not.toContain("Mag Tee.");
    expect(text).toContain("- Wohnt in Kiel.");
    await store.forgetEverything(me, bot);
    expect(await store.recall(me, bot, "Hallo")).toBe("");
  });

  it("notes when a fact was last used", async () => {
    await keep("Mag Tee.");
    await store.recall(me, bot, "Hallo");
    const [memory] = await store.listMemories(me, bot);
    expect(memory?.lastUsedAt).toEqual(expect.any(String));
  });

  it("changes a fact, but not into one that is there already", async () => {
    const [tea] = await keep("Mag Tee.", "Wohnt in Kiel.");
    expect(await store.changeFact(me, bot, tea!.id, " Mag  Kaffee. ")).toEqual({
      id: tea!.id,
      fact: "Mag Kaffee.",
    });
    expect(await store.changeFact(me, bot, tea!.id, "wohnt in Kiel")).toBe(
      "known",
    );
    await store.forgetFact(me, bot, tea!.id);
    expect(await store.changeFact(me, bot, tea!.id, "Mag Saft.")).toBeNull();
  });

  it("never keeps the same fact twice", async () => {
    await keep("Mag Tee.");
    expect(await keep("mag tee.")).toEqual([]);
    expect(await facts()).toEqual(["Mag Tee."]);
  });
});

describe("whose memory it is", () => {
  it("is hidden from a colleague in the same workspace and from everyone else", async () => {
    const [tea] = await store.keepFacts(me, bot, ["Mag Tee."], null);
    const colleague = await db.seedTenant("colleague");
    await db.raw(
      `insert into osirus.organization_memberships (organization_id, user_id, role)
       values ($1, $2, 'member')`,
      [me.organizationId, colleague.userId],
    );
    const inMyWorkspace = { ...me, userId: colleague.userId };
    for (const other of [inMyWorkspace, await db.seedTenant("stranger")]) {
      expect(await facts(other)).toEqual([]);
      expect(await store.forgetFact(other, bot, tea!.id)).toBe(false);
      await store.forgetEverything(other, bot);
      // Not even with the right person in the condition.
      expect(
        await db.queryAs(
          other.userId,
          "select id from osirus.bot_memories where user_id = $1",
          [me.userId],
        ),
      ).toEqual([]);
    }
    expect(await facts()).toEqual(["Mag Tee."]);
  });

  it("stays when the message goes, and goes with the bot or the account", async () => {
    await store.keepFacts(me, bot, ["Mag Tee."], messageId);
    await store.setRemembering(me, bot, false);
    await db.raw("delete from osirus.messages where id = $1", [messageId]);
    expect(await facts()).toEqual(["Mag Tee."]);
    await db.raw("delete from osirus.agents where id = $1", [bot]);
    expect(await facts()).toEqual([]);

    const second = await newBot(me);
    await store.keepFacts(me, second, ["Mag Tee."], null);
    await store.setRemembering(me, second, false);
    await db.raw("delete from osirus.organizations where id = $1", [
      me.organizationId,
    ]);
    const left = await db.raw(
      `select user_id from osirus.bot_memories where user_id = $1
       union all select user_id from osirus.bot_memory_off where user_id = $1`,
      [me.userId],
    );
    expect(left).toEqual([]);
  });
});
