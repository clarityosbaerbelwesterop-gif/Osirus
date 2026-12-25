import { randomUUID } from "node:crypto";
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
import { channelApi } from "./helpers/team-channel-api";
import {
  clockOf,
  generalChannel,
  mentionsOf,
  storedMessage,
} from "./helpers/team-channels";
import {
  addMember,
  fullTeam,
  seedPerson,
  storeSubscription,
} from "./helpers/team-hub";

// The routes of a team's channels, as the screens call them: what they
// answer, what they refuse, and how little an open page costs while nothing
// happens. The database is real; the session is a stub.

const holder = vi.hoisted(() => ({
  db: null as TestDatabase | null,
  person: null as TestIdentity | null,
  statements: [] as string[],
  /** Whose questions the AI was sent to answer. */
  started: [] as string[],
}));

vi.mock("../src/lib/db/client", () => ({
  queryAs: (userId: string, text: string, params?: unknown[]) => {
    holder.statements.push(text);
    return holder.db!.queryAs(userId, text, params);
  },
  querySystem: (text: string, params?: unknown[]) => {
    holder.statements.push(text);
    return holder.db!.querySystem(text, params);
  },
  db: () => {
    throw new Error("tests never reach Neon");
  },
}));
vi.mock("../src/lib/product/session", () => ({
  loadAuthUser: async () =>
    holder.person ? { id: holder.person.userId } : null,
  loadProductSession: async () =>
    holder.person
      ? {
          user: { id: holder.person.userId, email: "p@firma.example" },
          identity: holder.person,
        }
      : null,
}));

vi.mock("../src/lib/teams/answer-wake", () => ({
  startAnswers: (askerId: string) => holder.started.push(askerId),
}));

const api = channelApi({
  channels: await import("../src/app/api/teams/channels/route"),
  channel: await import("../src/app/api/teams/channels/[channelId]/route"),
  messages:
    await import("../src/app/api/teams/channels/[channelId]/messages/route"),
  thread:
    await import("../src/app/api/teams/channels/[channelId]/threads/[threadId]/route"),
  read: await import("../src/app/api/teams/channels/[channelId]/read/route"),
  changes: await import("../src/app/api/teams/channels/changes/route"),
  search: await import("../src/app/api/teams/channels/search/route"),
  message: await import("../src/app/api/teams/messages/[messageId]/route"),
  answer:
    await import("../src/app/api/teams/messages/[messageId]/answer/route"),
  tasks: await import("../src/app/api/teams/tasks/route"),
});
const { claimAnswer, finishAnswer } =
  await import("../src/lib/teams/answer-store");
const { listNotifications } = await import("../src/lib/product/notifications");
const { changeTask, loadTask } = await import("../src/lib/teams/tasks");
const { comeBack, goAway } = await import("../src/lib/teams/absence");
const { today } = await import("../src/lib/teams/words");

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  holder.db = db;
}, 120_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  holder.person = null;
  holder.started = [];
  // Every test starts with nothing counted against anybody.
  await db.raw("delete from osirus.request_rate_limits");
});

const as = (who: TestIdentity | null) => {
  holder.person = who;
};

async function talkingTeam(label: string) {
  const team = await fullTeam(db, label);
  return { ...team, general: await generalChannel(db, team.teamId) };
}

/** Write as somebody, and get the stored message. */
async function say(
  who: TestIdentity,
  channel: string,
  body: string,
  threadId?: string,
) {
  as(who);
  const answer = await api.post(channel, body, { threadId });
  expect(answer.status, answer.message).toBe(201);
  return answer.messages![0]!;
}

const summary = async (who: TestIdentity, channel: string) => {
  as(who);
  const { channels } = await api.changes(0, undefined, "1");
  const { unread, mentions } = channels.find((one) => one.id === channel)!;
  return { unread, mentions };
};

describe("opening and changing channels", () => {
  it("stores a channel tidied up, for everyone in the team to see", async () => {
    const team = await talkingTeam("Create");
    as(team.member);

    const created = await api.create({
      name: "  Einkauf \n Holz ",
      purpose: " Angebote   und Preise ",
    });

    expect(created.status).toBe(201);
    as(team.lead);
    const { channels } = await api.changes(0, undefined, "1");
    expect(channels.map((one) => one.name)).toEqual([
      "Allgemein",
      "Einkauf Holz",
    ]);
    expect(channels[1]).toMatchObject({
      purpose: "Angebote und Preise",
      createdBy: team.member.userId,
      general: false,
      archived: false,
      unread: 0,
    });
  });

  it("refuses what is no channel, and a name that is taken", async () => {
    const team = await talkingTeam("Names");
    as(team.lead);

    for (const body of [
      {},
      { name: "   " },
      { name: "x".repeat(61) },
      { name: "Gut", purpose: "x".repeat(201) },
    ])
      expect((await api.create(body)).status).toBe(400);
    expect(await api.create({ name: "allgemein" })).toMatchObject({
      status: 409,
      error: "name_taken",
    });
  });

  it("lets whoever made it and the admins change it, and nobody touch the general one", async () => {
    const team = await talkingTeam("Change");
    const tarik = await seedPerson(db, "TarikChange");
    await addMember(db, team.admin, team.teamId, tarik);
    as(team.member);
    const { id } = (await api.create({ name: "Messe" })).channel!;

    as(tarik);
    expect(await api.change(id, { name: "Von Tarik" })).toMatchObject({
      status: 403,
      error: "not_yours",
    });
    as(team.admin);
    expect((await api.change(id, { archived: true })).channel).toMatchObject({
      name: "Messe",
      archived: true,
    });
    as(team.member);
    expect(
      (await api.change(id, { name: "Messe Köln", archived: false })).channel,
    ).toMatchObject({ name: "Messe Köln", archived: false });
    as(team.lead);
    expect(await api.change(team.general, { archived: true })).toMatchObject({
      status: 403,
      error: "general",
    });
  });
});

describe("writing", () => {
  it("answers with the stored message, once for each key", async () => {
    const team = await talkingTeam("Post");
    as(team.member);
    const key = randomUUID();

    const first = await api.post(team.general, " Hallo \r\n zusammen ", {
      key,
    });
    const second = await api.post(team.general, "Hallo\n zusammen", { key });

    expect(first.status).toBe(201);
    expect(first.messages).toHaveLength(1);
    expect(first.messages![0]).toMatchObject({
      body: "Hallo \n zusammen",
      authorId: team.member.userId,
      key,
      answer: null,
      edited: false,
      deleted: false,
      thread: null,
      task: null,
    });
    expect(second.messages![0]!.id).toBe(first.messages![0]!.id);
    as(team.lead);
    const { messages } = await api.open(team.general);
    // The key is the writer's own affair.
    expect(messages.map((one) => [one.body, one.key])).toEqual([
      ["Hallo \n zusammen", null],
    ]);
  });

  it("stores a key once, also when it is sent to another channel", async () => {
    const team = await talkingTeam("Key");
    as(team.member);
    const { id } = (await api.create({ name: "Nebenan" })).channel!;
    const key = randomUUID();
    const first = await api.post(team.general, "Hallo", { key });

    const second = await api.post(id, "Hallo", { key });

    expect(second.status).toBe(201);
    expect(second.messages![0]!.id).toBe(first.messages![0]!.id);
    expect((await api.open(id)).messages).toEqual([]);
  });

  it("refuses what cannot be read, and what is too long", async () => {
    const team = await talkingTeam("Empty");
    as(team.member);

    for (const body of ["", "  \n ", "\u200b\u2060", "x".repeat(8_001)])
      expect((await api.post(team.general, body)).status, body).toBe(400);
    expect((await api.post(team.general, "👍")).status).toBe(201);
    expect((await api.post(team.general, "x".repeat(8_000))).status).toBe(201);
  });

  it("needs a team, a seat and an open channel, and says which is missing", async () => {
    const team = await talkingTeam("Needs");
    as(team.member);
    const { id } = (await api.create({ name: "Zu" })).channel!;
    await api.change(id, { archived: true });

    expect(await api.post(id, "Noch etwas")).toMatchObject({
      status: 409,
      error: "archived",
    });
    expect(await api.post(randomUUID(), "Wohin?")).toMatchObject({
      status: 404,
      error: "no_channel",
    });
    as(team.stranger);
    expect(await api.post(team.general, "Ich auch")).toMatchObject({
      status: 404,
      error: "no_team",
    });
    as(null);
    expect((await api.post(team.general, "Wer?")).status).toBe(401);

    const [sub] = await db.raw<{ id: string }>(
      "select stripe_subscription_id as id from osirus.billing_subscriptions where user_id = $1",
      [team.lead.userId],
    );
    await storeSubscription(db, team.lead.userId, {
      id: sub!.id,
      status: "past_due",
    });
    as(team.member);
    const idle = await api.post(team.general, "Noch da?");
    expect(idle).toMatchObject({ status: 409, error: "team_idle" });
    expect(idle.message).toContain("Zahlung");
    // Reading goes on.
    expect((await api.open(team.general)).status).toBe(200);
  });

  it("takes nothing from another site", async () => {
    const team = await talkingTeam("Origin");
    as(team.lead);

    expect(
      (await api.create({ name: "Falle" }, "https://boese.example")).status,
    ).toBe(403);
  });
});

describe("mentioning", () => {
  it("tells whoever is named, without the words of the message", async () => {
    const team = await talkingTeam("Named");
    const message = await say(
      team.member,
      team.general,
      "@LeaNamed das Passwort ist 4711",
    );

    const entries = await listNotifications(team.lead);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: "team_mention",
      title: "MiaNamed hat dich in „Allgemein“ erwähnt",
    });
    const [stored] = await db.raw<{ text: string }>(
      "select title || body as text from osirus.notifications where team_message_id = $1",
      [message.id],
    );
    expect(stored!.text).not.toContain("4711");
    expect(await summary(team.lead, team.general)).toEqual({
      unread: 1,
      mentions: 1,
    });
    expect(await mentionsOf(db, team.admin)).toEqual([]);
  });

  it("calls on everyone only for an admin", async () => {
    const team = await talkingTeam("All");

    expect(
      (await say(team.member, team.general, "@alle Kuchen!")).everyone,
    ).toBe(false);
    expect(await mentionsOf(db, team.lead)).toEqual([]);

    expect(
      (await say(team.admin, team.general, "@alle Kuchen!")).everyone,
    ).toBe(true);
    expect(await mentionsOf(db, team.lead)).toHaveLength(1);
    expect(await mentionsOf(db, team.member)).toHaveLength(1);
    expect((await listNotifications(team.member))[0]!.title).toBe(
      "AdamAll schreibt in „Allgemein“ an alle",
    );
  });
});

describe("reading", () => {
  it("counts what others wrote until it was read", async () => {
    const team = await talkingTeam("Unread");
    await say(team.member, team.general, "Eins");
    await say(team.member, team.general, "Zwei");
    const last = await say(team.lead, team.general, "Von mir selbst");

    expect((await summary(team.lead, team.general)).unread).toBe(2);
    as(team.lead);
    await api.read(team.general, last.position);

    expect((await summary(team.lead, team.general)).unread).toBe(0);
    expect((await summary(team.member, team.general)).unread).toBe(1);
  });

  it("knows whether somebody was away while others wrote", async () => {
    const team = await talkingTeam("Away");
    const { member, lead, general } = team;
    const wasAway = async () => {
      as(member);
      return (await api.open(general)).wasAway;
    };
    const readAll = async () => {
      as(member);
      await api.read(general, (await clockOf(db, team.teamId)).rev);
    };
    const until = today(new Date(Date.now() + 3 * 86_400_000));
    await say(lead, general, "Vorher");
    expect(await wasAway()).toBe(false);
    await readAll();

    await goAway(member.userId, { until, cover: "none", colleagueId: null });
    await say(member, general, "Bin dann mal weg");
    expect(await wasAway()).toBe(false);
    const missed = await say(lead, general, "Währenddessen");
    await comeBack(member.userId);
    expect(await wasAway()).toBe(true);
    await readAll();
    await say(lead, general, "Danach");
    expect(await wasAway()).toBe(false);

    // Nobody said that they are back: it ended with its last day.
    await db.raw(
      `update osirus.team_absences
          set ended_at = null, started_at = now() - interval '9 days',
              until = (now() at time zone 'Europe/Berlin')::date - 3
        where user_id = $1`,
      [member.userId],
    );
    expect(await wasAway()).toBe(false);
    await db.raw(
      `update osirus.team_messages set created_at = now() - interval '5 days'
        where channel_id = $1 and position > $2`,
      [general, missed.position],
    );
    expect(await wasAway()).toBe(true);
  });

  it("opens a channel at its end and goes back page by page, missing none", async () => {
    const team = await talkingTeam("Pages");
    await db.raw(
      `insert into osirus.team_messages (team_id, channel_id, position, changed, author_id, body)
       select $1, $2, n, n, $3, 'Nummer ' || n from generate_series(1, 120) n`,
      [team.teamId, team.general, team.member.userId],
    );
    await db.raw(
      "update osirus.team_channel_clocks set rev = 120 where team_id = $1",
      [team.teamId],
    );
    as(team.lead);

    const room = await api.open(team.general);
    expect(room).toMatchObject({
      rev: 120,
      readTo: 0,
      earlier: true,
      later: false,
      target: null,
    });
    const seen = room.messages.map((one) => one.position);
    let { earlier } = room;
    while (earlier) {
      const page = await api.page(team.general, { before: seen[0]! });
      seen.unshift(...page.messages.map((one) => one.position));
      earlier = page.earlier;
    }

    expect(seen).toEqual(Array.from({ length: 120 }, (_, index) => index + 1));
  });

  it("opens at the message a link leads to, and goes on from there to the end", async () => {
    const team = await talkingTeam("Target");
    await db.raw(
      `insert into osirus.team_messages (team_id, channel_id, position, changed, author_id, body)
       select $1, $2, n, n, $3, 'Nummer ' || n from generate_series(1, 200) n`,
      [team.teamId, team.general, team.member.userId],
    );
    await db.raw(
      "update osirus.team_channel_clocks set rev = 200 where team_id = $1",
      [team.teamId],
    );
    const [target] = await db.raw<{ id: string }>(
      "select id from osirus.team_messages where team_id = $1 and position = 60",
      [team.teamId],
    );
    const answer = await say(team.lead, team.general, "Im Faden", target!.id);

    const room = await api.open(team.general, target!.id);
    expect(room.target).toEqual({ id: target!.id, threadId: null });
    expect(room).toMatchObject({ earlier: true, later: true });
    const seen = room.messages.map((one) => one.position);
    expect(seen).toContain(60);
    let { later } = room;
    while (later) {
      const page = await api.page(team.general, { after: seen.at(-1)! });
      seen.push(...page.messages.map((one) => one.position));
      later = page.later;
    }
    expect(seen.at(-1)).toBe(200);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));

    // An answer is found in its thread, below the same message.
    const below = await api.open(team.general, answer.id);
    expect(below.target).toEqual({ id: answer.id, threadId: target!.id });
    expect(below.messages.some((one) => one.id === target!.id)).toBe(true);
    // A message that is gone, or of somewhere else, opens the end.
    const gone = await api.open(team.general, randomUUID());
    expect(gone.target).toBe("gone");
    expect(gone.later).toBe(false);
  });

  it("points out a mention in a thread until that thread was open", async () => {
    const team = await talkingTeam("ThreadCall");
    const above = await say(team.member, team.general, "Wer macht das?");
    await say(team.admin, team.general, "Ich nicht", above.id);
    const call = await say(
      team.member,
      team.general,
      "@LeaThreadCall du?",
      above.id,
    );

    as(team.lead);
    await api.read(team.general, call.position);
    // Read to its end, but nobody looked into the thread.
    expect(
      (await api.open(team.general)).answered.map((one) => one.id),
    ).toEqual([above.id]);
    expect(await summary(team.lead, team.general)).toEqual({
      unread: 0,
      mentions: 1,
    });

    await api.read(team.general, call.position, above.id);
    expect((await api.open(team.general)).answered).toEqual([]);
    expect((await summary(team.lead, team.general)).mentions).toBe(0);
  });

  it("names older messages with news in their threads", async () => {
    const team = await talkingTeam("Answered");
    const old = await say(team.member, team.general, "Lange her");
    await db.raw(
      `insert into osirus.team_messages (team_id, channel_id, position, changed, author_id, body)
       select $1, $2, 100 + n, 100 + n, $3, 'Nummer ' || n from generate_series(1, 60) n`,
      [team.teamId, team.general, team.member.userId],
    );
    await db.raw(
      "update osirus.team_channel_clocks set rev = 200 where team_id = $1",
      [team.teamId],
    );
    as(team.lead);
    await api.read(team.general, 200);
    await say(team.member, team.general, "Neu dazu", old.id);

    as(team.lead);
    const room = await api.open(team.general);

    expect(room.answered.map((one) => one.id)).toEqual([old.id]);
    expect(room.answered[0]!.thread).toMatchObject({ answers: 1 });
  });

  it("shows a thread with the message above it, and what became of it", async () => {
    const team = await talkingTeam("Thread");
    const question = await say(team.member, team.general, "Wer fährt?");
    const first = await say(team.lead, team.general, "Ich", question.id);
    const second = await say(team.admin, team.general, "Ich auch", first.id);
    as(team.admin);
    await api.remove(second.id);

    const thread = await api.thread(team.general, question.id);

    expect(thread.above.thread).toMatchObject({
      answers: 1,
      last: first.position,
      working: false,
    });
    expect(
      thread.messages.map((one) => [one.body, one.deleted, one.threadId]),
    ).toEqual([
      ["Ich", false, question.id],
      ["", true, question.id],
    ]);
    // An answer has no thread of its own.
    expect((await api.thread(team.general, first.id)).status).toBe(404);
  });
});

describe("what is new", () => {
  it("costs one statement while nothing happened, and writes nothing", async () => {
    const team = await talkingTeam("Idle");
    await say(team.member, team.general, "Hallo");
    as(team.lead);
    const { rev } = await clockOf(db, team.teamId);
    holder.statements = [];

    const answer = await api.changes(rev, team.general);

    expect(answer).toEqual({
      status: 200,
      teamId: team.teamId,
      rev,
      reset: false,
      messages: [],
      channels: [],
      people: null,
    });
    expect(holder.statements).toHaveLength(1);
    expect(holder.statements[0]).not.toMatch(
      /insert|update|delete|count\(|team_messages/i,
    );
  });

  it("finds that row by its key", async () => {
    const team = await talkingTeam("IdlePlan");
    as(team.lead);
    holder.statements = [];
    await api.changes((await clockOf(db, team.teamId)).rev);
    await db.raw("set enable_seqscan = off");

    const plan = (
      await db.queryAs<{ "QUERY PLAN": string }>(
        team.lead.userId,
        `explain ${holder.statements[0]}`,
        [team.lead.userId],
      )
    )
      .map((row) => row["QUERY PLAN"])
      .join("\n");

    await db.raw("reset enable_seqscan");
    expect(plan).toContain("team_channel_clocks_pkey");
    expect(plan).not.toContain("Seq Scan");
  });

  it("brings new, changed and deleted messages of the open channel", async () => {
    const team = await talkingTeam("News");
    const first = await say(team.member, team.general, "Um 10 Ur");
    const second = await say(team.member, team.general, "Falscher Kanal");
    const { rev } = await clockOf(db, team.teamId);
    as(team.member);
    await api.edit(first.id, "Um 10 Uhr");
    await api.remove(second.id);
    const answer = await say(team.admin, team.general, "Passt", first.id);

    as(team.lead);
    const news = await api.changes(rev, team.general);

    expect(
      news.messages.map((one) => [
        one.id,
        one.body,
        one.edited,
        one.deleted,
        one.thread?.answers ?? 0,
      ]),
    ).toEqual([
      [first.id, "Um 10 Uhr", true, false, 1],
      [second.id, "", false, true, 0],
      [answer.id, "Passt", false, false, 0],
    ]);
    expect(news.channels.map((one) => one.id)).toEqual([team.general]);
    // And then nothing, from the number it came with.
    expect((await api.changes(news.rev, team.general)).messages).toEqual([]);
  });

  it("tells of another channel only that something is unread there", async () => {
    const team = await talkingTeam("Elsewhere");
    as(team.member);
    const { id } = (await api.create({ name: "Nebenan" })).channel!;
    const { rev } = await clockOf(db, team.teamId);
    await say(team.member, id, "@LeaElsewhere schau");

    as(team.lead);
    const news = await api.changes(rev, team.general);

    expect(news.messages).toEqual([]);
    expect(news.channels).toEqual([
      expect.objectContaining({ id, unread: 1, mentions: 1 }),
    ]);
  });

  it("brings the people when somebody comes or is away, and only then", async () => {
    const team = await talkingTeam("Folks");
    const { rev } = await clockOf(db, team.teamId);
    await say(team.member, team.general, "Bin gleich weg");
    as(team.lead);
    expect((await api.changes(rev, team.general)).people).toBeNull();

    await db.queryAs(
      team.member.userId,
      "select osirus.go_away((now() at time zone 'Europe/Berlin')::date + 3, 'none', null)",
    );

    const { people } = await api.changes(rev, team.general);
    expect(people!.members).toHaveLength(3);
    expect(people!.absences.map((one) => one.userId)).toEqual([
      team.member.userId,
    ]);
  });

  it("starts again when a page is too far behind, or ahead of its team", async () => {
    const team = await talkingTeam("Reset");
    await db.raw(
      `insert into osirus.team_messages (team_id, channel_id, position, changed, author_id, body)
       select $1, $2, n, n, $3, 'Nummer ' || n from generate_series(1, 260) n`,
      [team.teamId, team.general, team.member.userId],
    );
    await db.raw(
      "update osirus.team_channel_clocks set rev = 5000 where team_id = $1",
      [team.teamId],
    );
    as(team.lead);

    for (const since of [0, 6000])
      expect(await api.changes(since, team.general)).toMatchObject({
        rev: 5000,
        reset: true,
        messages: [],
        people: { members: expect.any(Array) },
      });
    await db.raw(
      "update osirus.team_channel_clocks set rev = 300 where team_id = $1",
      [team.teamId],
    );
    expect((await api.changes(0, team.general)).reset).toBe(true);
    expect((await api.changes(100, team.general)).messages).toHaveLength(160);
  });

  it("ends when the person has left the team, or is signed out", async () => {
    const team = await talkingTeam("Left");
    await db.queryAs(
      team.member.userId,
      "delete from osirus.team_members where user_id = $1",
      [team.member.userId],
    );

    as(team.member);
    expect(await api.changes(0, team.general)).toMatchObject({ status: 404 });
    as(null);
    expect((await api.changes(0, team.general)).status).toBe(401);
  });

  it("refuses an address that makes no sense", async () => {
    const team = await talkingTeam("Query");
    as(team.lead);

    for (const query of [
      {},
      { since: "-1" },
      { since: "x" },
      { since: "1", channel: "allgemein" },
    ])
      expect(
        (
          await api.call(
            await import("../src/app/api/teams/channels/changes/route"),
            "GET",
            { query },
          )
        ).status,
      ).toBe(400);
  });
});

describe("changing and deleting messages", () => {
  it("is for whoever wrote them; admins may delete", async () => {
    const team = await talkingTeam("Own");
    const message = await say(team.member, team.general, "Von Mia");

    as(team.lead);
    expect(await api.edit(message.id, "Von Lea")).toMatchObject({
      status: 403,
      error: "not_yours",
    });
    const tarik = await seedPerson(db, "TarikOwn");
    await addMember(db, team.admin, team.teamId, tarik);
    as(tarik);
    expect(await api.remove(message.id)).toMatchObject({
      status: 403,
      error: "not_yours",
    });
    as(team.lead);
    const removed = await api.remove(message.id);
    expect(removed.messages![0]).toMatchObject({ deleted: true, body: "" });
    as(team.member);
    expect(await api.edit(message.id, "Doch")).toMatchObject({
      status: 404,
      error: "no_message",
    });
  });
});

describe("asking the AI", () => {
  /** What a worker does with the person's next question. */
  async function settle(
    who: TestIdentity,
    result: Parameters<typeof finishAnswer>[1],
  ) {
    const claim = await claimAnswer(who.userId);
    if (claim.kind !== "claimed") throw new Error(claim.kind);
    await finishAnswer(claim, result);
  }

  it("shows at once that an answer is on its way, and starts it", async () => {
    const team = await talkingTeam("Ask");
    as(team.member);

    const { messages } = await api.post(team.general, "@Osirus was ist offen?");

    const [question, answer] = messages!;
    expect(question!.thread).toMatchObject({ answers: 0, working: true });
    expect(answer).toMatchObject({
      threadId: question!.id,
      answer: "working",
      authorId: team.member.userId,
      body: "",
    });
    expect(holder.started).toEqual([team.member.userId]);
    // Nobody was asked here.
    await api.post(team.general, "Osirus ist ein Programm");
    expect(holder.started).toHaveLength(1);
  });

  it("starts as well when a message asks only after it was changed, and only once", async () => {
    const team = await talkingTeam("AskLater");
    const message = await say(team.member, team.general, "Was ist offen?");

    const first = await api.edit(message.id, "@Osirus was ist offen?");
    const second = await api.edit(message.id, "@Osirus was ist noch offen?");

    expect(first.messages).toHaveLength(2);
    expect(second.messages).toHaveLength(1);
    expect(holder.started).toEqual([team.member.userId]);
  });

  it("can be stopped by whoever asked, and by nobody else", async () => {
    const team = await talkingTeam("StopIt");
    as(team.member);
    const { messages } = await api.post(team.general, "@Osirus?");
    const answer = messages![1]!;

    as(team.lead);
    expect(await api.stop(answer.id)).toMatchObject({
      status: 403,
      error: "not_yours",
    });
    as(team.member);
    expect(await api.stop(messages![0]!.id)).toMatchObject({ status: 404 });
    expect((await api.stop(answer.id)).messages![0]).toMatchObject({
      id: answer.id,
      answer: "stopped",
    });
    // Twice is no mistake.
    expect((await api.stop(answer.id)).status).toBe(200);
  });

  it("can be asked again after an answer that did not come, by the same person", async () => {
    const team = await talkingTeam("Again");
    as(team.member);
    const { messages } = await api.post(team.general, "@Osirus?");
    const answer = messages![1]!;
    await settle(team.member, { kind: "failed" });
    holder.started = [];

    as(team.lead);
    expect((await api.askAgain(answer.id)).status).toBe(403);
    expect(holder.started).toEqual([]);
    as(team.member);
    expect((await api.askAgain(answer.id)).messages![0]!.answer).toBe(
      "working",
    );
    expect(holder.started).toEqual([team.member.userId]);

    // It has come meanwhile: here it is, nothing to repeat.
    await settle(team.member, { kind: "answer", text: "Zwei Aufgaben." });
    expect((await api.askAgain(answer.id)).messages![0]).toMatchObject({
      answer: "done",
      body: "Zwei Aufgaben.",
    });
    expect(holder.started).toHaveLength(1);
  });

  it("says so when the question is gone", async () => {
    const team = await talkingTeam("AskGone");
    as(team.member);
    const { messages } = await api.post(team.general, "@Osirus?");
    await api.remove(messages![0]!.id);
    holder.started = [];

    expect(await api.askAgain(messages![1]!.id)).toMatchObject({
      status: 409,
      error: "no_question",
    });
    expect(holder.started).toEqual([]);
  });
});

describe("making a task from a message", () => {
  it("shows the task at the message, and the message on the task", async () => {
    const team = await talkingTeam("MakeTask");
    const message = await say(team.lead, team.general, "Angebot nachfassen");

    as(team.member);
    const made = await api.makeTask({
      title: "Angebot nachfassen",
      messageId: message.id,
      assigneeId: team.lead.userId,
    });

    const task = {
      id: made.task!.id,
      title: "Angebot nachfassen",
      state: "open",
      assigneeId: team.lead.userId,
    };
    expect(made.status).toBe(201);
    expect(made.messages).toMatchObject([{ id: message.id, task }]);
    const found = await loadTask(team.lead.userId, team.teamId, task.id);
    expect(found!.task.message).toEqual({
      id: message.id,
      channelId: team.general,
      channelName: "Allgemein",
    });
    expect((await listNotifications(team.lead)).map((one) => one.kind)).toEqual(
      ["team_task"],
    );

    // Everyone who has the channel open sees how it goes on.
    const { rev } = await clockOf(db, team.teamId);
    await changeTask(team.lead.userId, team.teamId, task.id, { state: "done" });
    as(team.admin);
    expect((await api.changes(rev, team.general)).messages).toMatchObject([
      { id: message.id, task: { ...task, state: "done" } },
    ]);
  });

  it("makes one task of a message, and none of one that is gone", async () => {
    const team = await talkingTeam("OneTask");
    const kept = await say(team.member, team.general, "Lager aufräumen");
    const gone = await say(team.member, team.general, "Doch nicht");
    await api.remove(gone.id);
    const make = (messageId: string) =>
      api.makeTask({ title: "Aufräumen", messageId });
    await make(kept.id);

    expect(await make(kept.id)).toMatchObject({
      status: 409,
      error: "has_task",
    });
    expect(await make(gone.id)).toMatchObject({
      status: 409,
      error: "no_message",
    });
  });
});

describe("searching", () => {
  it("finds words in every channel, with the place they stand at", async () => {
    const team = await talkingTeam("Search");
    as(team.member);
    const { id } = (await api.create({ name: "Einkauf" })).channel!;
    const first = await say(team.member, id, "Die **Eichenplatten** sind da");
    const second = await say(
      team.lead,
      team.general,
      "Welche Eichenplatte?",
      (await say(team.member, team.general, "Lieferung")).id,
    );

    as(team.admin);
    const found = await api.search("eichenplatte");

    expect(found.hits!.map((hit) => [hit.id, hit.channelId])).toEqual([
      [second.id, team.general],
      [first.id, id],
    ]);
    expect(found.hits![0]!.threadId).toBe(second.threadId);
    expect(found.hits![1]!.excerpt).toEqual([
      { text: "Die ", found: false },
      { text: "Eichenplatten", found: true },
      { text: " sind da", found: false },
    ]);
    expect(found.more).toBe(false);
    expect((await api.search("und")).hits).toEqual([]);
    expect((await api.search(" ")).status).toBe(400);
  });
});

describe("two teams", () => {
  it("answers as if the other's channels and messages did not exist", async () => {
    const own = await talkingTeam("Ours");
    const other = await talkingTeam("Others");
    const theirs = await say(other.member, other.general, "Geheim, Eiche");
    const before = await clockOf(db, other.teamId);

    as(own.lead);
    for (const answer of [
      await api.open(other.general),
      await api.open(other.general, theirs.id),
      await api.page(other.general, { before: 100 }),
      await api.thread(other.general, theirs.id),
      await api.thread(own.general, theirs.id),
      await api.post(other.general, "Hallo"),
      await api.change(other.general, { name: "Unser" }),
      await api.edit(theirs.id, "Unser"),
      await api.remove(theirs.id),
      await api.stop(theirs.id),
      await api.askAgain(theirs.id),
    ]) {
      expect(answer.status).toBe(404);
      expect(JSON.stringify(answer)).not.toContain("Geheim");
    }
    // Asking for it in one's own channel leads nowhere either.
    expect((await api.open(own.general, theirs.id)).target).toBe("gone");
    expect(
      await api.post(own.general, "Antwort", { threadId: theirs.id }),
    ).toMatchObject({ status: 409, error: "no_thread" });
    expect(
      await api.makeTask({ title: "Unsere", messageId: theirs.id }),
    ).toMatchObject({ status: 409, error: "no_message" });
    expect((await api.changes(0, other.general)).messages).toEqual([]);
    expect((await api.search("Eiche")).hits).toEqual([]);
    await api.read(other.general, 1_000);

    expect(await clockOf(db, other.teamId)).toEqual(before);
    expect((await storedMessage(db, theirs.id))!.body).toBe("Geheim, Eiche");
  });
});
