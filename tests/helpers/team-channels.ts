import { randomUUID } from "node:crypto";
import type { TestDatabase, TestIdentity } from "./pglite";

// Shared arrangement for the tests of the team's channels: what a person
// does there, called the way the product calls the database.

type Person = Pick<TestIdentity, "userId">;

export async function generalChannel(db: TestDatabase, teamId: string) {
  const [row] = await db.raw<{ id: string }>(
    "select id from osirus.team_channels where team_id = $1 and general",
    [teamId],
  );
  return row!.id;
}

export async function makeChannel(
  db: TestDatabase,
  person: Person,
  teamId: string,
  name: string,
) {
  const [row] = await db.queryAs<{ id: string }>(
    person.userId,
    `insert into osirus.team_channels (team_id, name, created_by)
     values ($1, $2, $3) returning id`,
    [teamId, name, person.userId],
  );
  return row!.id;
}

export type Posted = {
  outcome: string;
  message: string | null;
  answer: string | null;
};

/** Write a message; the words, whom it names, and what it asks for. */
export async function post(
  db: TestDatabase,
  person: Person,
  channelId: string,
  body: string,
  more: {
    thread?: string;
    key?: string;
    named?: Person[];
    everyone?: boolean;
    asks?: boolean;
  } = {},
): Promise<Posted> {
  const [row] = await db.queryAs<Posted>(
    person.userId,
    "select * from osirus.post_team_message($1, $2, $3, $4, $5::uuid[], $6, $7, $8)",
    [
      channelId,
      more.thread ?? null,
      body,
      more.key ?? randomUUID(),
      (more.named ?? []).map((one) => one.userId),
      more.everyone ?? false,
      more.asks ?? false,
      "Jemand hat dich erwähnt",
    ],
  );
  return row!;
}

/** The same, for a message that has to arrive. */
export async function say(...input: Parameters<typeof post>): Promise<string> {
  const posted = await post(...input);
  if (posted.outcome !== "posted")
    throw new Error(`not posted: ${posted.outcome}`);
  return posted.message!;
}

export type StoredMessage = {
  id: string;
  thread_id: string | null;
  author_id: string | null;
  author_kind: string;
  answer_state: string | null;
  body: string;
  everyone: boolean;
  position: number;
  changed: number;
  edited: boolean;
  deleted: boolean;
};

export async function storedMessage(db: TestDatabase, id: string) {
  const [row] = await db.raw<StoredMessage>(
    `select id, thread_id, author_id, author_kind, answer_state, body, everyone,
            position::int as position, changed::int as changed,
            edited_at is not null as edited, deleted_at is not null as deleted
       from osirus.team_messages where id = $1`,
    [id],
  );
  return row ?? null;
}

/** The team's clock now. */
export async function clockOf(db: TestDatabase, teamId: string) {
  const [row] = await db.raw<{ rev: number; people: number }>(
    `select rev::int as rev, people::int as people
       from osirus.team_channel_clocks where team_id = $1`,
    [teamId],
  );
  return row!;
}

/** The messages in a person's inbox that mention them, and whether read. */
export async function mentionsOf(db: TestDatabase, person: Person) {
  const rows = await db.queryAs<{ message: string; read: boolean }>(
    person.userId,
    `select team_message_id as message, read_at is not null as read
       from osirus.notifications
      where user_id = $1 and kind = 'team_mention' order by created_at`,
    [person.userId],
  );
  return rows;
}
