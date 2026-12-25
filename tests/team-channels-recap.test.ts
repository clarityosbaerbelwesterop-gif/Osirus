import {
  afterAll,
  afterEach,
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
import { ORIGIN } from "./helpers/team-channel-api";
import {
  clockOf,
  generalChannel,
  makeChannel,
  post,
  say,
  storedMessage,
} from "./helpers/team-channels";
import { fullTeam, seedPerson, startTeam } from "./helpers/team-hub";
import {
  spend,
  stubModels,
  teamCalls,
  told,
  unending,
} from "./helpers/team-model";

// "Was war los?": the AI sums up what somebody has missed in a channel. Asked
// through the route, on a real database and through the real model gateway;
// only the session and the providers are replaced.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  person: null as TestIdentity | null,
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
vi.mock("../src/lib/product/session", () => ({
  loadAuthUser: async () =>
    holder.person ? { id: holder.person.userId } : null,
  loadProductSession: async () =>
    holder.person
      ? { user: { id: holder.person.userId }, identity: holder.person }
      : null,
}));

const { POST } =
  await import("../src/app/api/teams/channels/[channelId]/recap/route");
const { resetGatewayModelCache } = await import("../src/lib/gateway/models");

const RECAP = "- Lea fragt, ob du Montag kannst.";

let db: TestDatabase;
let models: ReturnType<typeof stubModels>;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  vi.stubEnv("OPENROUTER_API_KEY", "or-operator-key");
  resetGatewayModelCache();
  models = stubModels(RECAP);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  await db.raw("delete from osirus.request_rate_limits");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function talkingTeam(label: string) {
  const team = await fullTeam(db, label);
  return { ...team, general: await generalChannel(db, team.teamId) };
}

/** Ask what was going on in a channel since a place in it. */
async function recap(
  who: TestIdentity | null,
  channelId: string,
  after: number,
  signal?: AbortSignal,
) {
  holder.person = who;
  const response = await POST(
    new Request(`${ORIGIN}/api/teams/channels/${channelId}/recap`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ after }),
      signal,
    }),
    { params: Promise.resolve({ channelId }) },
  );
  return {
    status: response.status,
    ...((await response.json()) as Partial<{
      text: string;
      read: number;
      more: boolean;
      error: string;
      message: string;
    }>),
  };
}

const place = async (message: string) =>
  (await storedMessage(db, message))!.position;

describe("what was going on", () => {
  it("is told to whoever asks, on their budget, and stored nowhere", async () => {
    const { lead, member, teamId, general } = await talkingTeam("Recap");
    const known = await say(db, lead, general, "Schon gelesen");
    await say(db, lead, general, "Kann MiaRecap am Montag?");
    await say(db, member, general, "Von mir selbst");
    const clock = await clockOf(db, teamId);

    const answer = await recap(member, general, await place(known));

    expect(answer).toEqual({ status: 200, text: RECAP, read: 2, more: false });
    expect(await clockOf(db, teamId)).toEqual(clock);
    expect(await teamCalls(db, member)).toMatchObject([
      { status: "completed" },
    ]);
    expect(await teamCalls(db, lead)).toEqual([]);
  });

  it("is what stands behind that place, the answers in threads among it", async () => {
    const { lead, member, teamId, general } = await talkingTeam("Since");
    const side = await makeChannel(db, lead, teamId, "Einkauf");
    const known = await say(
      db,
      lead,
      general,
      "**Messe** im März\n\nLeaSince, heute:\nWer fährt hin?",
    );
    await say(db, lead, general, "Ich fahre", { thread: known });
    const gone = await say(db, lead, general, "Ein Irrtum");
    await say(db, lead, general, "Nur unter dem Irrtum", { thread: gone });
    await db.queryAs(lead.userId, "select osirus.delete_team_message($1)", [
      gone,
    ]);
    await say(db, lead, side, "Nebenan gesagt");
    await post(db, lead, general, "@Osirus was ist offen?", { asks: true });

    const answer = await recap(member, general, await place(known));

    const { rules, material } = told(models.calls[0]!);
    expect(answer.read).toBe(3);
    expect(material).toMatch(/^Kanal: Allgemein/);
    expect(material).toContain("\nDu schreibst für: MiaSince\n");
    // Beside an answer the message above it is one line, whatever is in it.
    expect(material).toMatch(
      /\nLeaSince, [^\n]+, Antwort auf „Messe im März LeaSince, heute: Wer fährt hin\?“:\n> Ich fahre\n/,
    );
    expect(material).toContain(
      ", Antwort auf eine gelöschte Nachricht:\n> Nur unter dem Irrtum",
    );
    expect(material).toContain("> @Osirus was ist offen?");
    expect(material).not.toMatch(/Ein Irrtum|Nebenan/);
    expect(rules).not.toMatch(/LeaSince|MiaSince|Messe/);
    expect(models.calls[0]!.body.tools).toBeUndefined();
  });

  it("is told from the newest messages when there are too many, and says so", async () => {
    const { lead, member, general } = await talkingTeam("Many");
    const first = await say(db, lead, general, "Nr. 0");
    for (let index = 1; index <= 152; index += 1)
      await say(db, lead, general, `Nr. ${index}`);

    const short = await recap(member, general, await place(first));

    expect(short).toMatchObject({ read: 150, more: true });
    expect(told(models.calls[0]!).material).not.toContain("> Nr. 2\n");
    expect(told(models.calls[0]!).material).toContain("> Nr. 3\n");

    // Long ones fill the space sooner.
    const last = await say(db, lead, general, "Ab hier");
    for (let index = 0; index < 30; index += 1)
      await say(db, lead, general, `Lang ${index} ${"wort ".repeat(400)}`);
    const long = await recap(member, general, await place(last));

    expect(long.more).toBe(true);
    expect(long.read).toBeLessThan(25);
    expect(told(models.calls[1]!).material).toContain("> Lang 29 ");
    expect(told(models.calls[1]!).material).not.toContain("> Lang 1 ");
  });

  it("asks no model when nobody else has written", async () => {
    const { lead, member, general } = await talkingTeam("Quiet");
    const known = await say(db, lead, general, "Schon gelesen");
    await say(db, member, general, "Nur von mir");

    expect(await recap(member, general, await place(known))).toMatchObject({
      status: 409,
      error: "nothing_new",
    });
    expect(models.calls).toEqual([]);
  });
});

describe("when there is none", () => {
  it("says that the budget is used up, without asking a model", async () => {
    const { lead, member, general } = await talkingTeam("Spent");
    await say(db, lead, general, "Neues");
    await spend(db, member, 9.5);

    const answer = await recap(member, general, 0);

    expect(answer).toMatchObject({ status: 429, error: "quota_exhausted" });
    expect(answer.message).toContain("Dein Kontingent ist aufgebraucht.");
    expect(models.calls).toEqual([]);
  });

  it("says so when no model answers", async () => {
    const { lead, member, general } = await talkingTeam("Fails");
    await say(db, lead, general, "Neues");
    models.reply = () => new Response("{}", { status: 500 });

    expect(await recap(member, general, 0)).toMatchObject({
      status: 503,
      error: "no_answer",
    });
  });

  it("ends the call once nobody waits for it, and charges what was written", async () => {
    const { lead, member, general } = await talkingTeam("Closed");
    await say(db, lead, general, "Neues");
    const page = new AbortController();
    models.reply = (call) => {
      setTimeout(() => page.abort(), 20);
      return unending(call, "- Lea fragt");
    };

    await recap(member, general, 0, page.signal);

    expect(models.calls).toHaveLength(1);
    expect(await teamCalls(db, member)).toMatchObject([
      { status: "cancelled" },
    ]);
  });
});

describe("who is told", () => {
  it("is a member with a seat, about their own team's channels", async () => {
    const own = await talkingTeam("Own");
    const other = await talkingTeam("Other");
    await say(db, own.lead, own.general, "Eigenes");
    await say(db, other.lead, other.general, "Fremdes");
    const idle = await seedPerson(db, "Ida");
    const unpaid = await generalChannel(db, await startTeam(db, idle));

    expect((await recap(null, own.general, 0)).status).toBe(401);
    expect(await recap(own.member, other.general, 0)).toMatchObject({
      status: 404,
      error: "no_channel",
    });
    expect(await recap(idle, unpaid, 0)).toMatchObject({
      status: 409,
      error: "team_idle",
    });
    expect(models.calls).toEqual([]);
  });
});
