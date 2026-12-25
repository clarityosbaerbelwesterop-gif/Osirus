import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs script without type declarations
import { splitSqlStatements } from "../scripts/lib/sql-statements.mjs";
import {
  CHANNEL_LIMITS,
  MAX_OPEN_CHANNELS,
} from "../src/lib/teams/channel-types";
import {
  createTestDatabase,
  type TestDatabase,
  type TestIdentity,
} from "./helpers/pglite";
import {
  clockOf,
  generalChannel,
  makeChannel,
  mentionsOf,
  post,
  say,
  storedMessage,
} from "./helpers/team-channels";
import {
  addMember,
  fullTeam as paidTeam,
  seedPerson,
  startTeam,
  storeSubscription,
} from "./helpers/team-hub";

// The rules of a team's channels as the database enforces them (migration
// 053), below every route and screen. Two teams share one database here, and
// neither may see, reach or point into the other.

let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
}, 120000);

afterAll(async () => {
  await db.close();
});

/** A paid team with its general channel. */
async function talkingTeam(label: string, seats?: number) {
  const team = await paidTeam(db, label, seats);
  return { ...team, general: await generalChannel(db, team.teamId) };
}

/** End the subscription, so that nobody in the team has a seat. */
async function endTeam(lead: TestIdentity) {
  const [sub] = await db.raw<{ id: string }>(
    "select stripe_subscription_id as id from osirus.billing_subscriptions where user_id = $1",
    [lead.userId],
  );
  await storeSubscription(db, lead.userId, { id: sub!.id, status: "canceled" });
}

const leave = (person: TestIdentity) =>
  db.queryAs(
    person.userId,
    "delete from osirus.team_members where user_id = $1",
    [person.userId],
  );

/** As lib/privacy/account.ts does it: the own workspace, then the person. */
async function deleteAccount(person: TestIdentity) {
  await db.querySystem(
    "delete from osirus.organizations where created_by = $1",
    [person.userId],
  );
  await db.querySystem("delete from osirus.users where id = $1", [
    person.userId,
  ]);
}

const TABLES = [
  "team_channel_clocks",
  "team_channels",
  "team_messages",
  "team_channel_reads",
  "team_answer_jobs",
] as const;

describe("the general channel", () => {
  it("is there from the first day of a team, one of it", async () => {
    const lead = await seedPerson(db, "LeaFirst");

    const teamId = await startTeam(db, lead);

    const channels = await db.queryAs<{ name: string; general: boolean }>(
      lead.userId,
      "select name, general from osirus.team_channels where team_id = $1",
      [teamId],
    );
    expect(channels).toEqual([{ name: "Allgemein", general: true }]);
  });

  it("cannot be renamed, closed or deleted, not even by the lead", async () => {
    const { lead, teamId, general } = await talkingTeam("General");
    const change = (what: string) =>
      db.queryAs(
        lead.userId,
        `update osirus.team_channels set ${what} where id = $1 returning id`,
        [general],
      );

    expect(await change("name = 'Anderes'")).toEqual([]);
    expect(await change("archived_at = now()")).toEqual([]);
    await expect(
      db.queryAs(lead.userId, "delete from osirus.team_channels"),
    ).rejects.toThrow(/permission denied/);
    expect(await generalChannel(db, teamId)).toBe(general);
  });
});

describe("two teams side by side", () => {
  it("shows neither a stranger nor another team anything", async () => {
    const own = await talkingTeam("Here");
    const other = await talkingTeam("There");
    await say(db, own.member, own.general, "Angebot Nordlicht verschickt", {
      named: [own.admin],
      asks: true,
    });

    for (const outsider of [own.stranger, other.member, other.lead]) {
      for (const table of TABLES)
        expect(
          await db.queryAs(
            outsider.userId,
            `select 1 from osirus.${table} where team_id = $1`,
            [own.teamId],
          ),
          table,
        ).toEqual([]);
      expect(
        await db.queryAs(
          outsider.userId,
          "select id from osirus.search_team_messages('Angebot', null, 20)",
        ),
      ).toEqual([]);
    }
  });

  it("lets nobody write, change or read marks in the other's channels", async () => {
    const own = await talkingTeam("Mine");
    const other = await talkingTeam("Theirs");
    const theirs = await say(db, other.member, other.general, "Hallo");
    const question = await post(db, other.member, other.general, "Und?", {
      asks: true,
    });
    const before = await clockOf(db, other.teamId);

    const asLead = <T>(sql: string, params: unknown[]) =>
      db.queryAs<T>(own.lead.userId, sql, params);
    expect(await post(db, own.lead, other.general, "Hier bin ich")).toEqual({
      outcome: "no_channel",
      message: null,
      answer: null,
    });
    expect(
      await asLead(
        "select outcome from osirus.edit_team_message($1, 'x', '{}', false, false, '')",
        [theirs],
      ),
    ).toEqual([{ outcome: "no_message" }]);
    expect(
      await asLead("select osirus.delete_team_message($1) as done", [theirs]),
    ).toEqual([{ done: false }]);
    expect(
      await asLead("select osirus.stop_team_answer($1) as done", [
        question.answer,
      ]),
    ).toEqual([{ done: false }]);
    expect(
      await asLead("select osirus.repeat_team_answer($1) as done", [
        question.answer,
      ]),
    ).toEqual([{ done: "no_message" }]);
    await asLead("select osirus.read_team_channel($1, 100, null)", [
      other.general,
    ]);
    await expect(
      asLead(
        `insert into osirus.team_channels (team_id, name, created_by)
         values ($1, 'Fremd', $2)`,
        [other.teamId, own.lead.userId],
      ),
    ).rejects.toThrow(/row-level security/);
    expect(
      await asLead(
        "update osirus.team_channels set name = 'Fremd' where team_id = $1 returning id",
        [other.teamId],
      ),
    ).toEqual([]);

    expect((await storedMessage(db, theirs))!.body).toBe("Hallo");
    expect(await clockOf(db, other.teamId)).toEqual(before);
    expect(
      await db.raw(
        "select 1 from osirus.team_channel_reads where user_id = $1 and team_id = $2",
        [own.lead.userId, other.teamId],
      ),
    ).toEqual([]);
  });

  it("never lets one row point into the other team, whoever writes it", async () => {
    const own = await talkingTeam("Left");
    const other = await talkingTeam("Right");
    const mine = await say(db, own.member, own.general, "Hier");
    const theirs = await say(db, other.member, other.general, "Dort");
    const second = await makeChannel(db, own.member, own.teamId, "Zweiter");
    const elsewhere = await say(db, own.member, second, "Anderer Kanal");
    // As the owner of the tables, past every policy and function.
    const message = (channel: string, thread: string | null) =>
      db.raw(
        `insert into osirus.team_messages
           (team_id, channel_id, thread_id, position, changed, body)
         values ($1, $2, $3, 1, 1, 'x')`,
        [own.teamId, channel, thread],
      );

    await expect(message(other.general, null)).rejects.toThrow(
      /team_messages_channel_fkey/,
    );
    await expect(message(own.general, theirs)).rejects.toThrow(
      /team_messages_thread_fkey/,
    );
    // Not into another channel of the same team either.
    await expect(message(own.general, elsewhere)).rejects.toThrow(
      /team_messages_thread_fkey/,
    );
    await expect(
      db.raw(
        `insert into osirus.team_channel_reads (team_id, channel_id, user_id, read_to)
         values ($1, $2, $3, 1)`,
        [own.teamId, own.general, other.member.userId],
      ),
    ).rejects.toThrow(/team_channel_reads_member_fkey/);
    await expect(
      db.queryAs(
        own.member.userId,
        `insert into osirus.team_tasks (team_id, title, created_by, message_id)
         values ($1, 'Fremde Nachricht', $2, $3)`,
        [own.teamId, own.member.userId, theirs],
      ),
    ).rejects.toThrow(/team_tasks_message_fkey/);
    expect(await storedMessage(db, mine)).not.toBeNull();
  });

  it("names nobody of the other team, whatever is asked for", async () => {
    const own = await talkingTeam("Names1");
    const other = await talkingTeam("Names2");

    await say(db, own.lead, own.general, "@alle schaut mal", {
      named: [other.member, own.stranger],
      everyone: true,
    });

    expect(await mentionsOf(db, other.member)).toEqual([]);
    expect(await mentionsOf(db, own.stranger)).toEqual([]);
    expect(await mentionsOf(db, own.member)).toHaveLength(1);
  });
});

describe("the rights on the tables and functions", () => {
  it("force the policies on every table, the owner included", async () => {
    const rows = await db.raw<{ relname: string }>(
      `select relname from pg_class
        where relnamespace = 'osirus'::regnamespace
          and relname = any($1::text[])
          and relrowsecurity and relforcerowsecurity`,
      [[...TABLES]],
    );

    expect(rows).toHaveLength(TABLES.length);
  });

  it("leave messages, clocks, marks and jobs to the functions alone", async () => {
    const { lead, teamId, general } = await talkingTeam("Direct");
    const message = await say(db, lead, general, "Bleibt");
    const as = (sql: string, params: unknown[] = []) =>
      db.queryAs(lead.userId, sql, params);

    for (const [sql, params] of [
      [
        `insert into osirus.team_messages (team_id, channel_id, position, changed, author_id, body)
         values ($1, $2, 1, 1, $3, 'x')`,
        [teamId, general, lead.userId],
      ],
      ["update osirus.team_messages set body = 'x'", []],
      ["delete from osirus.team_messages", []],
      ["update osirus.team_channel_clocks set rev = 0", []],
      ["update osirus.team_channel_reads set read_to = 0", []],
      ["delete from osirus.team_answer_jobs", []],
      ["update osirus.team_channels set general = true", []],
      ["update osirus.team_channels set created_by = null", []],
      ["update osirus.team_tasks set message_id = null", []],
    ] as [string, unknown[]][])
      await expect(as(sql, params), sql).rejects.toThrow(/permission denied/);
    expect((await storedMessage(db, message))!.body).toBe("Bleibt");
  });

  // Every function can be called by the application's role (migration 020), so
  // the parts the others share must be worth nothing by themselves.
  it("give nobody a way around the checks through the shared parts", async () => {
    const { lead, admin, member, stranger, teamId, general } =
      await talkingTeam("Parts");
    const message = await say(db, member, general, "Von Mia");
    const asked = await post(db, member, general, "Was ist offen?", {
      asks: true,
    });
    const before = await clockOf(db, teamId);
    const everyone = `array['${lead.userId}', '${admin.userId}', '${member.userId}']::uuid[]`;

    for (const person of [lead, stranger]) {
      for (const call of [
        `osirus.next_channel_rev('${teamId}')`,
        `osirus.take_channel_turn('${teamId}', '${person.userId}', '{}')`,
        `osirus.open_team_answer('${message}')`,
        `osirus.end_team_answers(array['${asked.answer}']::uuid[], 'failed', 1)`,
        `osirus.open_team_channels('${teamId}')`,
      ])
        await expect(
          db.queryAs(person.userId, `select ${call}`),
          call,
        ).rejects.toThrow(/permission denied/);
      await db.queryAs(
        person.userId,
        `select osirus.tell_mentioned('${message}', ${everyone}, 'x')`,
      );
    }

    expect(await clockOf(db, teamId)).toEqual(before);
    expect((await storedMessage(db, asked.answer!))!.answer_state).toBe(
      "working",
    );
    // Not one entry in anybody else's inbox.
    for (const person of [admin, member])
      expect(await mentionsOf(db, person)).toEqual([]);
    expect(
      await db.queryAs(
        stranger.userId,
        `select osirus.addressed_in_team('${teamId}', ${everyone}, true) as people`,
      ),
    ).toEqual([{ people: [] }]);
  });

  it("keep the workers' functions for the system", async () => {
    const { lead } = await talkingTeam("Workers");

    for (const call of [
      "osirus.due_team_answers()",
      `osirus.claim_team_answer('${lead.userId}')`,
      `osirus.finish_team_answer('${randomUUID()}', 1, 'answer', 'x', null)`,
    ])
      await expect(
        db.queryAs(lead.userId, `select ${call}`),
        call,
      ).rejects.toThrow(/system caller only/);
  });
});

describe("channels", () => {
  it("are made by anyone with a seat, and seen by everyone in the team", async () => {
    const { lead, admin, member, teamId } = await talkingTeam("Make");

    const id = await makeChannel(db, member, teamId, "Einkauf");

    for (const person of [lead, admin, member])
      expect(
        await db.queryAs(
          person.userId,
          "select name from osirus.team_channels where id = $1",
          [id],
        ),
      ).toEqual([{ name: "Einkauf" }]);
    await expect(
      db.queryAs(
        member.userId,
        `insert into osirus.team_channels (team_id, name, created_by)
         values ($1, 'Im Namen anderer', $2)`,
        [teamId, admin.userId],
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("are changed by whoever made them and by the admins, nobody else", async () => {
    const { lead, admin, member, teamId } = await talkingTeam("Change");
    const mia = member;
    const tarik = await seedPerson(db, "TarikChange");
    await addMember(db, admin, teamId, tarik);
    const id = await makeChannel(db, mia, teamId, "Werkstatt");
    const rename = (person: TestIdentity, name: string) =>
      db.queryAs(
        person.userId,
        "update osirus.team_channels set name = $2 where id = $1 returning name",
        [id, name],
      );

    expect(await rename(tarik, "Von Tarik")).toEqual([]);
    expect(await rename(mia, "Werkstatt Nord")).toHaveLength(1);
    expect(await rename(admin, "Werkstatt Süd")).toHaveLength(1);
    expect(await rename(lead, "Werkstatt")).toHaveLength(1);
  });

  it("have a name only one open channel uses", async () => {
    const { lead, teamId } = await talkingTeam("Unique");
    const first = await makeChannel(db, lead, teamId, "Vertrieb");

    await expect(makeChannel(db, lead, teamId, " vertrieb ")).rejects.toThrow(
      /team_channels_open_name/,
    );
    await db.queryAs(
      lead.userId,
      "update osirus.team_channels set archived_at = now() where id = $1",
      [first],
    );
    await makeChannel(db, lead, teamId, "Vertrieb");
    await expect(
      db.queryAs(
        lead.userId,
        "update osirus.team_channels set archived_at = null where id = $1",
        [first],
      ),
    ).rejects.toThrow(/team_channels_open_name/);
  });

  it("take nothing new once closed, but what is there can be read and taken back", async () => {
    const { lead, member, teamId } = await talkingTeam("Closed");
    const id = await makeChannel(db, member, teamId, "Messe 2025");
    const message = await say(db, member, id, "Standplan ist da");
    await db.queryAs(
      lead.userId,
      "update osirus.team_channels set archived_at = now() where id = $1",
      [id],
    );

    expect((await post(db, member, id, "Noch etwas")).outcome).toBe("archived");
    const [edited] = await db.queryAs<{ outcome: string }>(
      member.userId,
      "select outcome from osirus.edit_team_message($1, 'Neu', '{}', false, false, '')",
      [message],
    );
    expect(edited!.outcome).toBe("archived");
    expect((await storedMessage(db, message))!.body).toBe("Standplan ist da");
    await db.queryAs(member.userId, "select osirus.delete_team_message($1)", [
      message,
    ]);
    expect((await storedMessage(db, message))!.deleted).toBe(true);
  });

  it("are limited to what a list can hold, and closing one makes room", async () => {
    const { lead, teamId } = await talkingTeam("Many");
    await db.raw(
      `insert into osirus.team_channels (team_id, name, created_by)
       select $1, 'Kanal ' || n, $2 from generate_series(1, $3::int) n`,
      [teamId, lead.userId, MAX_OPEN_CHANNELS - 1],
    );

    await expect(makeChannel(db, lead, teamId, "Einer mehr")).rejects.toThrow(
      /too many open channels/,
    );
    await db.queryAs(
      lead.userId,
      "update osirus.team_channels set archived_at = now() where team_id = $1 and name = 'Kanal 1'",
      [teamId],
    );
    await makeChannel(db, lead, teamId, "Einer mehr");
    await expect(
      db.queryAs(
        lead.userId,
        "update osirus.team_channels set archived_at = null where team_id = $1 and name = 'Kanal 1'",
        [teamId],
      ),
    ).rejects.toThrow(/too many open channels/);
  });
});

describe("writing", () => {
  it("takes a seat; reading does not", async () => {
    const { lead, member, general } = await talkingTeam("Seat");
    const message = await say(db, member, general, "Vorher geschrieben");
    await endTeam(lead);

    expect((await post(db, member, general, "Nachher")).outcome).toBe(
      "no_seat",
    );
    const [edited] = await db.queryAs<{ outcome: string }>(
      member.userId,
      "select outcome from osirus.edit_team_message($1, 'Neu', '{}', false, false, '')",
      [message],
    );
    expect(edited!.outcome).toBe("no_seat");
    expect(
      await db.queryAs(
        member.userId,
        "select body from osirus.team_messages where id = $1",
        [message],
      ),
    ).toEqual([{ body: "Vorher geschrieben" }]);
    // One's own words can be taken back all the same.
    await db.queryAs(member.userId, "select osirus.delete_team_message($1)", [
      message,
    ]);
    expect((await storedMessage(db, message))!.body).toBe("");
  });

  it("stores a message once, however often it is sent", async () => {
    const { member, admin, teamId, general } = await talkingTeam("Once");
    const key = randomUUID();

    const [first, second] = await Promise.all([
      post(db, member, general, "Doppelt geklickt", {
        key,
        named: [admin],
        asks: true,
      }),
      post(db, member, general, "Doppelt geklickt", {
        key,
        named: [admin],
        asks: true,
      }),
    ]);

    expect(second).toEqual(first);
    expect(first!.answer).not.toBeNull();
    const rows = await db.raw(
      "select id from osirus.team_messages where team_id = $1",
      [teamId],
    );
    expect(rows).toHaveLength(2);
    expect(await mentionsOf(db, admin)).toHaveLength(1);
  });

  it("puts an answer to an answer into the same thread, and stays in the channel", async () => {
    const { lead, member, teamId, general } = await talkingTeam("Threads");
    const question = await say(db, lead, general, "Wer fährt zur Messe?");
    const answer = await say(db, member, general, "Ich", { thread: question });

    const second = await say(db, lead, general, "Danke", { thread: answer });

    expect((await storedMessage(db, second))!.thread_id).toBe(question);
    const other = await makeChannel(db, lead, teamId, "Nebenan");
    expect(
      (await post(db, lead, other, "Falscher Kanal", { thread: question }))
        .outcome,
    ).toBe("no_thread");
  });

  it("accepts the longest text the page allows and no longer one", async () => {
    const { member, general } = await talkingTeam("Long");
    const longest = "ä".repeat(CHANNEL_LIMITS.message);

    await say(db, member, general, longest);

    await expect(post(db, member, general, `${longest}ä`)).rejects.toThrow(
      /team_messages_body_check/,
    );
    await expect(post(db, member, general, "  ")).rejects.toThrow(
      /team_messages_body_check/,
    );
  });
});

describe("changing and taking back", () => {
  const edit = async (
    person: TestIdentity,
    message: string,
    body: string,
    more: { named?: TestIdentity[]; asks?: boolean } = {},
  ) => {
    const [row] = await db.queryAs<{ outcome: string; answer: string | null }>(
      person.userId,
      "select * from osirus.edit_team_message($1, $2, $3::uuid[], false, $4, 'x')",
      [
        message,
        body,
        (more.named ?? []).map((one) => one.userId),
        more.asks ?? false,
      ],
    );
    return row!;
  };
  const remove = async (person: TestIdentity, message: string) => {
    const [row] = await db.queryAs<{ gone: boolean }>(
      person.userId,
      "select osirus.delete_team_message($1) as gone",
      [message],
    );
    return row!.gone;
  };

  it("lets only the writer change a message, and marks it", async () => {
    const { lead, member, general } = await talkingTeam("Edit");
    const message = await say(db, member, general, "Um 10 Ur");

    expect((await edit(lead, message, "Um 11 Uhr")).outcome).toBe("no_message");
    expect((await edit(member, message, "Um 10 Ur")).outcome).toBe("edited");
    expect((await storedMessage(db, message))!.edited).toBe(false);
    expect((await edit(member, message, "Um 10 Uhr")).outcome).toBe("edited");

    expect(await storedMessage(db, message)).toMatchObject({
      body: "Um 10 Uhr",
      edited: true,
    });
  });

  it("lets the writer and the admins delete, and leaves an empty place", async () => {
    const { admin, member, teamId, general } = await talkingTeam("Delete");
    const tarik = await seedPerson(db, "TarikDelete");
    await addMember(db, admin, teamId, tarik);
    const own = await say(db, member, general, "Geheimzahl 4711", {
      named: [tarik],
    });
    const other = await say(db, member, general, "Unpassend");
    const answer = await say(db, tarik, general, "Welche?", { thread: own });

    expect(await remove(tarik, own)).toBe(false);
    expect(await remove(member, own)).toBe(true);
    expect(await remove(admin, other)).toBe(true);
    // A second time changes nothing.
    expect(await remove(member, own)).toBe(true);

    for (const id of [own, other])
      expect(await storedMessage(db, id)).toMatchObject({
        body: "",
        deleted: true,
        edited: false,
      });
    expect((await storedMessage(db, answer))!.body).toBe("Welche?");
    expect((await edit(member, own, "Doch wieder da")).outcome).toBe(
      "no_message",
    );
    expect(await mentionsOf(db, tarik)).toEqual([]);
    expect(
      await db.queryAs(
        member.userId,
        "select id from osirus.search_team_messages('Geheimzahl', null, 20)",
      ),
    ).toEqual([]);
  });

  it("tells those a change names, and takes it back from those it names no longer", async () => {
    const { lead, admin, member, general } = await talkingTeam("EditNames");
    const message = await say(db, member, general, "@Lea schau mal", {
      named: [lead],
    });

    await edit(member, message, "@Adam schau mal", { named: [admin] });

    expect(await mentionsOf(db, lead)).toEqual([]);
    expect(await mentionsOf(db, admin)).toEqual([{ message, read: false }]);
  });

  it("asks the AI when a change asks for it, once", async () => {
    const { member, general } = await talkingTeam("EditAsks");
    const message = await say(db, member, general, "Osirus, was ist offen?");

    const first = await edit(member, message, "@Osirus was ist offen?", {
      asks: true,
    });
    const second = await edit(member, message, "@Osirus was ist noch offen?", {
      asks: true,
    });

    expect(first.answer).not.toBeNull();
    expect(second.answer).toBeNull();
    expect(await storedMessage(db, first.answer!)).toMatchObject({
      thread_id: message,
      author_kind: "ai",
      answer_state: "working",
    });
  });
});

describe("what is new since a number", () => {
  const since = async (person: TestIdentity, teamId: string, rev: number) =>
    (
      await db.queryAs<{ id: string }>(
        person.userId,
        `select id from osirus.team_messages
          where team_id = $1 and changed > $2 order by changed, position`,
        [teamId, rev],
      )
    ).map((row) => row.id);

  it("is every message written, changed, answered or deleted after it", async () => {
    const { lead, member, teamId, general } = await talkingTeam("Since");
    const first = await say(db, member, general, "Eins");
    const second = await say(db, member, general, "Zwei");
    const third = await say(db, member, general, "Drei");
    const seen = (await clockOf(db, teamId)).rev;
    expect(await since(lead, teamId, seen)).toEqual([]);

    await db.queryAs(
      member.userId,
      "select osirus.edit_team_message($1, 'Eins!', '{}', false, false, '')",
      [first],
    );
    await db.queryAs(member.userId, "select osirus.delete_team_message($1)", [
      second,
    ]);
    const answer = await say(db, lead, general, "Zu drei", { thread: third });

    expect(await since(lead, teamId, seen)).toEqual([
      first,
      second,
      third,
      answer,
    ]);
    const now = (await clockOf(db, teamId)).rev;
    expect(await since(lead, teamId, now)).toEqual([]);
    expect((await storedMessage(db, answer))!.position).toBe(now);
  });

  it("numbers messages in the order they were written, for each team by itself", async () => {
    const own = await talkingTeam("Count1");
    const other = await talkingTeam("Count2");
    const before = await clockOf(db, other.teamId);

    const ids = [];
    for (const word of ["a", "b", "c", "d"])
      ids.push(await say(db, own.member, own.general, word));

    const positions = [];
    for (const id of ids)
      positions.push((await storedMessage(db, id))!.position);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(new Set(positions).size).toBe(ids.length);
    expect(await clockOf(db, other.teamId)).toEqual(before);
  });

  it("is found by one index, also behind the policies", async () => {
    const { lead, member, teamId, general } = await talkingTeam("Plan");
    for (let n = 0; n < 40; n += 1)
      await say(db, member, general, `Nachricht ${n}`);
    await db.raw("analyze osirus.team_messages");
    await db.raw("set enable_seqscan = off");

    const plan = (
      await db.queryAs<{ "QUERY PLAN": string }>(
        lead.userId,
        `explain select id from osirus.team_messages
          where team_id = $1 and changed > $2 order by changed limit 200`,
        [teamId, 30],
      )
    )
      .map((row) => row["QUERY PLAN"])
      .join("\n");

    await db.raw("reset enable_seqscan");
    expect(plan).toContain("team_messages_changed_idx");
    expect(plan).toMatch(/Index Cond: \(\(team_id = .* AND \(changed > /);
  });

  it("tells when somebody joins, changes, goes away, comes back or leaves", async () => {
    const { lead, member, teamId } = await talkingTeam("People");
    const people = async () => (await clockOf(db, teamId)).people;
    const seen = [await people()];
    const step = async (what: () => Promise<unknown>) => {
      await what();
      seen.push(await people());
    };
    const nora = await seedPerson(db, "NoraPeople");

    await step(() => addMember(db, lead, teamId, nora));
    await step(() =>
      db.queryAs(
        lead.userId,
        "update osirus.team_members set role = 'admin' where user_id = $1",
        [nora.userId],
      ),
    );
    await step(() =>
      db.queryAs(
        member.userId,
        "select osirus.go_away((now() at time zone 'Europe/Berlin')::date + 3, 'none', null)",
      ),
    );
    await step(() => db.queryAs(member.userId, "select osirus.come_back()"));
    await step(() => leave(nora));

    expect(seen).toEqual([...new Set(seen)].sort((a, b) => a - b));
    expect(seen).toHaveLength(6);
  });
});

describe("being mentioned", () => {
  const read = (
    person: TestIdentity,
    channel: string,
    to: number,
    thread: string | null = null,
  ) =>
    db.queryAs(person.userId, "select osirus.read_team_channel($1, $2, $3)", [
      channel,
      to,
      thread,
    ]);

  it("puts one entry into the inbox of each person named, never the writer", async () => {
    const { lead, admin, member, general } = await talkingTeam("Named");

    const message = await say(db, member, general, "@Lea und ich", {
      named: [lead, member, lead],
    });

    expect(await mentionsOf(db, lead)).toEqual([{ message, read: false }]);
    expect(await mentionsOf(db, member)).toEqual([]);
    expect(await mentionsOf(db, admin)).toEqual([]);
  });

  it("reaches everyone only when an admin calls on everyone", async () => {
    const { lead, admin, member, general } = await talkingTeam("Everyone");

    const byMember = await say(db, member, general, "@alle", {
      everyone: true,
    });
    expect((await storedMessage(db, byMember))!.everyone).toBe(false);
    expect(await mentionsOf(db, lead)).toEqual([]);

    const byAdmin = await say(db, admin, general, "@alle", { everyone: true });
    expect((await storedMessage(db, byAdmin))!.everyone).toBe(true);
    for (const person of [lead, member])
      expect(await mentionsOf(db, person)).toEqual([
        { message: byAdmin, read: false },
      ]);
    expect(await mentionsOf(db, admin)).toEqual([]);
  });

  it("is done with once the message was read, in a thread once that was open", async () => {
    const { lead, member, teamId, general } = await talkingTeam("Read");
    const top = await say(db, member, general, "@Lea oben", { named: [lead] });
    const inside = await say(db, member, general, "@Lea im Faden", {
      thread: top,
      named: [lead],
    });
    const seen = (await clockOf(db, teamId)).rev;
    const later = await say(db, member, general, "@Lea später", {
      named: [lead],
    });

    await read(lead, general, seen);
    expect(await mentionsOf(db, lead)).toEqual([
      { message: top, read: true },
      { message: inside, read: false },
      { message: later, read: false },
    ]);

    await read(lead, general, seen, top);
    expect((await mentionsOf(db, lead))[1]).toEqual({
      message: inside,
      read: true,
    });
  });
});

describe("read up to here", () => {
  const marks = (person: TestIdentity) =>
    db.queryAs<{ channel_id: string; read_to: number }>(
      person.userId,
      "select channel_id, read_to::int as read_to from osirus.team_channel_reads",
    );
  const read = (person: TestIdentity, channel: string, to: number) =>
    db.queryAs(person.userId, "select osirus.read_team_channel($1, $2, null)", [
      channel,
      to,
    ]);

  it("starts for a newcomer at the day they join", async () => {
    const { admin, member, teamId, general } = await talkingTeam("New");
    await say(db, member, general, "Lange her");
    const nora = await seedPerson(db, "NoraNew");

    await addMember(db, admin, teamId, nora);

    const { rev } = await clockOf(db, teamId);
    expect(await marks(nora)).toEqual([{ channel_id: general, read_to: rev }]);
  });

  it("only moves forward, and never past what there is", async () => {
    const { member, teamId, general } = await talkingTeam("Forward");
    await say(db, member, general, "Eins");
    await say(db, member, general, "Zwei");
    const { rev } = await clockOf(db, teamId);
    const mine = async () => (await marks(member))[0]!.read_to;

    await read(member, general, 1_000_000);
    expect(await mine()).toBe(rev);
    await read(member, general, rev - 1);
    expect(await mine()).toBe(rev);
  });

  it("is seen by nobody else, not even the lead", async () => {
    const { lead, member, teamId, general } = await talkingTeam("Private");
    await read(member, general, (await clockOf(db, teamId)).rev);

    const seen = await db.queryAs(
      lead.userId,
      "select 1 from osirus.team_channel_reads where user_id = $1",
      [member.userId],
    );

    expect(seen).toEqual([]);
    expect(await marks(member)).toHaveLength(1);
  });
});

describe("a task made from a message", () => {
  const makeTask = (
    person: TestIdentity,
    teamId: string,
    message: string,
    title = "Angebot nachfassen",
  ) =>
    db
      .queryAs<{ id: string }>(
        person.userId,
        `insert into osirus.team_tasks (team_id, title, created_by, message_id)
         values ($1, $2, $3, $4) returning id`,
        [teamId, title, person.userId, message],
      )
      .then((rows) => rows[0]!.id);

  it("exists once per message, and its changes show at the message", async () => {
    const { member, teamId, general } = await talkingTeam("Task");
    const message = await say(db, member, general, "Bitte nachfassen");
    const changed = async () => (await storedMessage(db, message))!.changed;
    const start = await changed();

    const task = await makeTask(member, teamId, message);
    const made = await changed();
    await expect(makeTask(member, teamId, message)).rejects.toThrow(
      /team_tasks_message_key/,
    );
    await db.queryAs(
      member.userId,
      "update osirus.team_tasks set state = 'done' where id = $1",
      [task],
    );
    const done = await changed();
    await db.queryAs(
      member.userId,
      "delete from osirus.team_tasks where id = $1",
      [task],
    );
    const gone = await changed();

    expect(made).toBeGreaterThan(start);
    expect(done).toBeGreaterThan(made);
    expect(gone).toBeGreaterThan(done);
    // Free again for another try.
    await makeTask(member, teamId, message);
  });

  it("leaves tasks without a message as they were", async () => {
    const { member, teamId } = await talkingTeam("Plain");
    const before = await clockOf(db, teamId);

    await db.queryAs(
      member.userId,
      `insert into osirus.team_tasks (team_id, title, created_by)
       values ($1, 'Ohne Nachricht', $2)`,
      [teamId, member.userId],
    );

    expect(await clockOf(db, teamId)).toEqual(before);
  });
});

describe("searching", () => {
  const search = (person: TestIdentity, text: string, before?: number) =>
    db.queryAs<{ id: string; marked: string }>(
      person.userId,
      "select id, marked from osirus.search_team_messages($1, $2, 20)",
      [text, before ?? null],
    );

  it("finds other forms of a German word and the beginning of a long one, newest first", async () => {
    const { lead, member, teamId, general } = await talkingTeam("Search");
    const other = await makeChannel(db, lead, teamId, "Einkauf");
    const first = await say(
      db,
      member,
      general,
      "Die Eichenplatten für das Hotel sind **bestellt**.",
    );
    const second = await say(db, lead, other, "Welche Eichenplatte genau?");
    await say(db, lead, other, "Buche ist auch da.");

    expect((await search(lead, "eichenplatte")).map((hit) => hit.id)).toEqual([
      second,
      first,
    ]);
    expect((await search(lead, "Eichen")).map((hit) => hit.id)).toEqual([
      second,
      first,
    ]);
    expect((await search(member, "Hotels bestellen"))[0]!.marked).toBe(
      "Die Eichenplatten für das \uE000Hotel\uE001 sind **\uE000bestellt\uE001**.",
    );
  });

  it("goes on after the last hit, and finds nothing for words without meaning", async () => {
    const { member, general } = await talkingTeam("Paged");
    const ids = [];
    for (let n = 1; n <= 3; n += 1)
      ids.push(await say(db, member, general, `Lieferung Nummer ${n}`));
    const second = (await storedMessage(db, ids[1]!))!;

    expect(
      (await search(member, "Lieferung", second.position)).map((hit) => hit.id),
    ).toEqual([ids[0]]);
    for (const nothing of ["", "   ", "und", "&|!()", "'", "\\"])
      expect(await search(member, nothing), nothing).toEqual([]);
  });

  it("asks the index for the own team's words only", async () => {
    const own = await talkingTeam("Index1");
    const other = await talkingTeam("Index2");
    const mine = await say(db, own.member, own.general, "Palette Nussbaum");
    await say(db, other.member, other.general, "Palette Kirsche");

    expect((await search(own.lead, "Palette")).map((hit) => hit.id)).toEqual([
      mine,
    ]);
    await db.raw("set enable_seqscan = off");
    const plan = (
      await db.raw<{ "QUERY PLAN": string }>(
        `explain select 1 from osirus.team_messages m
          where osirus.team_message_words(m.team_id, m.body)
                @@ (quote_literal('${own.teamId}')::tsquery && 'palett'::tsquery)`,
      )
    )
      .map((row) => row["QUERY PLAN"])
      .join("\n");
    await db.raw("reset enable_seqscan");
    expect(plan).toContain("team_messages_words_idx");
  });
});

describe("leaving", () => {
  it("ends everything the person sees, and keeps what they wrote", async () => {
    const { admin, member, teamId, general } = await talkingTeam("Leave");
    const message = await say(db, member, general, "Bleibt lesbar");
    await say(db, admin, general, "@Mia noch da?", { named: [member] });
    const open = await post(db, member, general, "Was ist offen?", {
      asks: true,
    });

    await leave(member);

    for (const table of TABLES)
      expect(
        await db.queryAs(
          member.userId,
          `select 1 from osirus.${table} where team_id = $1`,
          [teamId],
        ),
        table,
      ).toEqual([]);
    expect((await post(db, member, general, "Noch da")).outcome).toBe(
      "no_channel",
    );
    expect(await mentionsOf(db, member)).toEqual([]);
    const [kept] = await db.queryAs<{ body: string; author_id: string }>(
      admin.userId,
      "select body, author_id from osirus.team_messages where id = $1",
      [message],
    );
    expect(kept).toEqual({ body: "Bleibt lesbar", author_id: member.userId });
    // Nobody pays for the answer any more, so it does not come.
    expect((await storedMessage(db, open.answer!))!.answer_state).toBe(
      "stopped",
    );
    expect(
      await db.raw("select 1 from osirus.team_answer_jobs where team_id = $1", [
        teamId,
      ]),
    ).toEqual([]);
  });

  it("with the whole account leaves the words without a name", async () => {
    const { admin, member, teamId, general } = await talkingTeam("Account");
    const channel = await makeChannel(db, member, teamId, "Von Mia");
    const message = await say(db, member, general, "Von mir");
    const open = await post(db, member, channel, "Was ist offen?", {
      asks: true,
    });

    await deleteAccount(member);

    expect(await storedMessage(db, message)).toMatchObject({
      body: "Von mir",
      author_id: null,
    });
    expect(await storedMessage(db, open.answer!)).toMatchObject({
      author_id: null,
      answer_state: "stopped",
    });
    expect(
      await db.queryAs(
        admin.userId,
        "select created_by from osirus.team_channels where id = $1",
        [channel],
      ),
    ).toEqual([{ created_by: null }]);
    expect(
      await db.raw(
        "select 1 from osirus.team_channel_reads where user_id = $1",
        [member.userId],
      ),
    ).toEqual([]);
  });

  // Whoever goes may have a message that is stamped twice on the way: its
  // open answer ends, and the task made from it loses its person.
  it("works while the AI answers and a task made from the question is one's own", async () => {
    const { member, teamId, general } = await talkingTeam("Busy");
    const question = await post(db, member, general, "Was ist offen?", {
      asks: true,
    });
    const [task] = await db.queryAs<{ id: string }>(
      member.userId,
      `insert into osirus.team_tasks (team_id, title, created_by, assignee_id, message_id)
       values ($1, 'Klären', $2, $2, $3) returning id`,
      [teamId, member.userId, question.message],
    );

    await deleteAccount(member);

    expect(await storedMessage(db, question.message!)).toMatchObject({
      body: "Was ist offen?",
      author_id: null,
    });
    expect(
      await db.raw(
        "select assignee_id, created_by from osirus.team_tasks where id = $1",
        [task!.id],
      ),
    ).toEqual([{ assignee_id: null, created_by: null }]);
  });
});

describe("the end of a team", () => {
  const nothingLeft = async (teamId: string, person: TestIdentity) => {
    for (const table of TABLES)
      expect(
        await db.raw(`select 1 from osirus.${table} where team_id = $1`, [
          teamId,
        ]),
        table,
      ).toEqual([]);
    expect(await mentionsOf(db, person)).toEqual([]);
  };
  const busyTeam = async (label: string) => {
    const team = await talkingTeam(label);
    const message = await say(db, team.lead, team.general, "@Mia los", {
      named: [team.member],
    });
    await say(db, team.member, team.general, "Ja", { thread: message });
    // Several people with open answers below one message, and tasks from
    // messages in the lead's own hands.
    for (const person of [team.lead, team.member])
      await post(db, person, team.general, "Was ist offen?", {
        thread: message,
        asks: true,
      });
    for (const from of [
      message,
      await say(db, team.lead, team.general, "Zwei"),
    ])
      await db.queryAs(
        team.lead.userId,
        `insert into osirus.team_tasks (team_id, title, created_by, assignee_id, message_id)
         values ($1, 'Los', $2, $2, $3)`,
        [team.teamId, team.lead.userId, from],
      );
    return team;
  };

  it("takes every channel, message, mark and open question along", async () => {
    const { lead, member, teamId } = await busyTeam("Dissolve");
    await endTeam(lead);

    const gone = await db.queryAs(
      lead.userId,
      "delete from osirus.teams where id = $1 returning id",
      [teamId],
    );

    expect(gone).toHaveLength(1);
    await nothingLeft(teamId, member);
  });

  // Before migration 053 this failed: the history of such a task names the
  // lead twice, and the account could not be deleted.
  it("lets a lead go who has a task they gave themselves", async () => {
    const lead = await seedPerson(db, "LeaOwnTask");
    const teamId = await startTeam(db, lead, { seats: 2 });
    await db.queryAs(
      lead.userId,
      `insert into osirus.team_tasks (team_id, title, created_by, assignee_id)
       values ($1, 'Selbst gestellt', $2, $2)`,
      [teamId, lead.userId],
    );

    await deleteAccount(lead);

    for (const table of ["teams", "users"])
      expect(
        await db.raw(
          `select 1 from osirus.${table} where id = any($1::uuid[])`,
          [[teamId, lead.userId]],
        ),
      ).toEqual([]);
  });

  it("does the same when the lead's account is deleted", async () => {
    const { lead, member, teamId } = await busyTeam("LeadGone");

    await deleteAccount(lead);

    await nothingLeft(teamId, member);
  });
});

describe("the migration", () => {
  const source = readFileSync(
    joinPath(process.cwd(), "db", "migrations", "053_team_channels.sql"),
    "utf8",
  );
  const run = async () => {
    for (const statement of splitSqlStatements(source) as string[])
      await db.raw(statement);
  };

  it("can run a second time without losing or doubling anything", async () => {
    const { member, teamId, general } = await talkingTeam("Twice");
    const message = await say(db, member, general, "Steht schon da");
    const before = await clockOf(db, teamId);

    await run();

    expect(await generalChannel(db, teamId)).toBe(general);
    expect((await storedMessage(db, message))!.body).toBe("Steht schon da");
    expect(await clockOf(db, teamId)).toEqual(before);
    const [row] = await db.raw<{ def: string }>(
      "select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'notifications_kind_check'",
    );
    for (const kind of ["bot_message", "team_task", "team_mention"])
      expect(row!.def).toContain(`'${kind}'`);
  });

  it("gives a team from before it the general channel, once", async () => {
    const { lead, member, teamId } = await talkingTeam("Before");
    // As the team stood before the channels existed.
    await db.raw("delete from osirus.team_channels where team_id = $1", [
      teamId,
    ]);
    await db.raw("delete from osirus.team_channel_clocks where team_id = $1", [
      teamId,
    ]);

    await run();
    await run();

    const channels = await db.queryAs<{ id: string; name: string }>(
      member.userId,
      "select id, name from osirus.team_channels where team_id = $1",
      [teamId],
    );
    expect(channels.map((one) => one.name)).toEqual(["Allgemein"]);
    await say(db, lead, channels[0]!.id, "Es geht los");
  });
});
