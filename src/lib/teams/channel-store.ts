import "server-only";
import { queryAs } from "../db/client";
import { listAbsences } from "./absence";
import { excerpt } from "./channel-text";
import {
  UNREAD_COUNTED,
  type AnswerState,
  type ChangesView,
  type ChannelsView,
  type ChannelView,
  type MessageView,
  type PageView,
  type PeopleView,
  type RoomView,
  type SearchHit,
} from "./channel-types";
import { listMembers } from "./store";
import type { TaskState } from "./task-types";

// A team's channels. Every statement runs as the person who asks: the
// policies of migration 053 decide what they read, and its functions what
// they may write.
//
// A read that a page goes on from begins with the team's clock. Whatever is
// committed after that has a higher number and comes with the next look.

const iso = (value: string | Date) => new Date(value).toISOString();

/** Messages that come at once, opening a channel or scrolling up. */
const PAGE = 50;
/** Around the message a link leads to: so many before it. */
const BEFORE_TARGET = 15;
/** More changes than this since the last look, and the page starts again. */
const MOST_CHANGES = 200;
/** Threads with news that are pointed out when a channel opens. */
const MOST_ANSWERED = 20;
const HITS = 20;

export type Clock = { teamId: string; rev: number; people: number };

/** The number of the person's team, or null without one. Two keys, no more. */
export async function channelClock(userId: string): Promise<Clock | null> {
  const [row] = await queryAs<{
    team_id: string;
    rev: string | number;
    people: string | number;
  }>(
    userId,
    `select c.team_id, c.rev, c.people
       from osirus.team_members m
       join osirus.team_channel_clocks c on c.team_id = m.team_id
      where m.user_id = $1::uuid`,
    [userId],
  );
  return row
    ? {
        teamId: row.team_id,
        rev: Number(row.rev),
        people: Number(row.people),
      }
    : null;
}

export async function loadPeople(
  userId: string,
  teamId: string,
): Promise<PeopleView> {
  const [members, absences] = await Promise.all([
    listMembers(userId, teamId),
    listAbsences(userId, teamId),
  ]);
  return { members, absences };
}

// Channels --------------------------------------------------------------------

/** What stands around every channel: the list, the people, and since when. */
export async function openChannels(
  userId: string,
  teamId: string,
): Promise<ChannelsView> {
  const clock = await channelClock(userId);
  const [channels, people] = await Promise.all([
    listChannels(userId, teamId),
    loadPeople(userId, teamId),
  ]);
  return { rev: clock?.rev ?? 0, channels, people };
}

/** The team's channels, the general one first; all, or only a few of them. */
export async function listChannels(
  userId: string,
  teamId: string,
  only: { ids?: string[]; general?: true; changedSince?: number } = {},
): Promise<ChannelView[]> {
  const rows = await queryAs<{
    id: string;
    name: string;
    purpose: string;
    general: boolean;
    created_by: string | null;
    archived: boolean;
    unread: number;
    mentions: number;
  }>(
    userId,
    `select c.id, c.name, c.purpose, c.general, c.created_by,
            c.archived_at is not null as archived,
            (select count(*)::int from (
               select 1 from osirus.team_messages m
                where m.channel_id = c.id
                  and m.position > coalesce(r.read_to, 0)
                  and m.deleted_at is null
                  and case m.author_kind
                        when 'ai' then m.answer_state = 'done'
                        else m.author_id is distinct from $1::uuid
                      end
                limit ${UNREAD_COUNTED}
             ) news) as unread,
            (select count(*)::int
               from osirus.notifications n
               join osirus.team_messages m on m.id = n.team_message_id
              where n.user_id = $1::uuid and n.kind = 'team_mention'
                and n.read_at is null and m.channel_id = c.id) as mentions
       from osirus.team_channels c
       left join osirus.team_channel_reads r
              on r.channel_id = c.id and r.user_id = $1::uuid
      where c.team_id = $2::uuid
        and ($3::uuid[] is null or c.id = any($3::uuid[]))
        and ($4::bigint is null or c.changed > $4::bigint or c.id in (
              select m.channel_id from osirus.team_messages m
               where m.team_id = $2::uuid and m.changed > $4::bigint))
        and ($5::boolean is null or c.general)
      order by c.general desc, lower(c.name), c.id`,
    [
      userId,
      teamId,
      only.ids ?? null,
      only.changedSince ?? null,
      only.general ?? null,
    ],
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    purpose: row.purpose,
    general: row.general,
    createdBy: row.created_by,
    archived: row.archived,
    unread: row.unread,
    mentions: row.mentions,
  }));
}

export async function channelOf(
  userId: string,
  teamId: string,
  channelId: string,
): Promise<ChannelView | null> {
  const [channel] = await listChannels(userId, teamId, { ids: [channelId] });
  return channel ?? null;
}

/** The channel every team has, the first one to see. */
export async function generalChannel(userId: string, teamId: string) {
  const [channel] = await listChannels(userId, teamId, { general: true });
  return channel ?? null;
}

type ChannelRefusal = "no_seat" | "name_taken" | "too_many";

function refusal(error: unknown): ChannelRefusal | null {
  const { code, constraint } = (error ?? {}) as {
    code?: string;
    constraint?: string;
  };
  if (code === "42501") return "no_seat";
  if (code === "54000") return "too_many";
  if (code === "23505" && constraint === "team_channels_open_name")
    return "name_taken";
  return null;
}

export async function createChannel(
  userId: string,
  teamId: string,
  input: { name: string; purpose: string },
): Promise<{ id: string } | { refused: ChannelRefusal }> {
  try {
    const [row] = await queryAs<{ id: string }>(
      userId,
      `insert into osirus.team_channels (team_id, name, purpose, created_by)
       values ($1::uuid, $2, $3, $4::uuid) returning id`,
      [teamId, input.name, input.purpose, userId],
    );
    return { id: row!.id };
  } catch (error) {
    const refused = refusal(error);
    if (!refused) throw error;
    return { refused };
  }
}

/** Rename, describe, archive or open again. False without such a channel. */
export async function changeChannel(
  userId: string,
  teamId: string,
  channelId: string,
  change: { name?: string; purpose?: string; archived?: boolean },
): Promise<boolean | { refused: ChannelRefusal }> {
  try {
    const rows = await queryAs<{ id: string }>(
      userId,
      `update osirus.team_channels
          set name = coalesce($3, name),
              purpose = coalesce($4, purpose),
              archived_at = case $5::boolean
                              when true then coalesce(archived_at, now())
                              when false then null
                              else archived_at
                            end
        where id = $1::uuid and team_id = $2::uuid
        returning id`,
      [
        channelId,
        teamId,
        change.name ?? null,
        change.purpose ?? null,
        change.archived ?? null,
      ],
    );
    return rows.length > 0;
  } catch (error) {
    const refused = refusal(error);
    if (!refused) throw error;
    return { refused };
  }
}

// Reading messages ------------------------------------------------------------

type MessageRow = {
  id: string;
  channel_id: string;
  thread_id: string | null;
  position: string | number;
  changed: string | number;
  author_id: string | null;
  answer_state: AnswerState | null;
  body: string;
  everyone: boolean;
  client_key: string | null;
  created_at: string | Date;
  edited: boolean;
  deleted: boolean;
  answers: number | null;
  last: string | number | null;
  last_at: string | Date | null;
  working: boolean | null;
  unanswered: boolean | null;
  task_id: string | null;
  task_title: string | null;
  task_state: TaskState | null;
  task_assignee: string | null;
};

const view = (row: MessageRow): MessageView => ({
  id: row.id,
  channelId: row.channel_id,
  threadId: row.thread_id,
  position: Number(row.position),
  changed: Number(row.changed),
  authorId: row.author_id,
  answer: row.answer_state,
  body: row.body,
  everyone: row.everyone,
  key: row.client_key,
  createdAt: iso(row.created_at),
  edited: row.edited,
  deleted: row.deleted,
  thread:
    row.answers || row.working || row.unanswered
      ? {
          answers: row.answers ?? 0,
          last: Number(row.last ?? 0),
          lastAt: row.last_at ? iso(row.last_at) : null,
          working: Boolean(row.working),
          unanswered: Boolean(row.unanswered),
        }
      : null,
  task: row.task_id
    ? {
        id: row.task_id,
        title: row.task_title!,
        state: row.task_state!,
        assigneeId: row.task_assignee,
      }
    : null,
});

/**
 * The messages a condition picks, in the order it gives them. $1 is whoever
 * reads: nobody else learns that somebody's budget is used up.
 */
async function messagesWhere(
  userId: string,
  picked: string,
  params: unknown[],
): Promise<MessageView[]> {
  const rows = await queryAs<MessageRow>(
    userId,
    `with picked as (${picked})
     select m.id, m.channel_id, m.thread_id, m.position, m.changed,
            m.author_id, m.body, m.everyone, m.created_at,
            case when m.answer_state = 'refused'
                  and m.author_id is distinct from $1::uuid
                 then 'failed' else m.answer_state end as answer_state,
            case when m.author_id = $1::uuid then m.client_key end
              as client_key,
            m.edited_at is not null as edited,
            m.deleted_at is not null as deleted,
            below.answers, below.last, below.last_at, below.working,
            below.unanswered,
            task.id as task_id, task.title as task_title,
            task.state as task_state, task.assignee_id as task_assignee
       from picked
       join osirus.team_messages m on m.id = picked.id
       left join lateral (
         select count(*) filter (where given.readable)::int as answers,
                max(given.position) filter (where given.readable) as last,
                max(given.created_at) filter (where given.readable) as last_at,
                bool_or(given.answer_state = 'working') as working,
                bool_or(given.answer_state in ('refused', 'failed')
                        and given.position = given.newest) as unanswered
           from (
             select a.position, a.created_at, a.answer_state,
                    a.deleted_at is null
                      and coalesce(a.answer_state, 'done') = 'done' as readable,
                    max(a.position) filter (where a.deleted_at is null) over ()
                      as newest
               from osirus.team_messages a
              where a.thread_id = m.id
           ) given
       ) below on m.thread_id is null
       left join osirus.team_tasks task on task.message_id = m.id
      order by m.position`,
    [userId, ...params],
  );
  return rows.map(view);
}

export const messagesById = (userId: string, ids: string[]) =>
  messagesWhere(userId, "select unnest($2::uuid[]) as id", [ids]);

/** The messages of a channel, or the answers in a thread, around a place. */
export async function loadPage(
  userId: string,
  where: { channelId: string } | { threadId: string },
  from: { before?: number; after?: number } = {},
  size: number = PAGE,
): Promise<PageView> {
  const inThread = "threadId" in where;
  const forward = from.after !== undefined;
  const messages = await messagesWhere(
    userId,
    `select id from osirus.team_messages
      where ${inThread ? "thread_id = $2::uuid" : "channel_id = $2::uuid and thread_id is null"}
        and ($3::bigint is null or position < $3::bigint)
        and ($4::bigint is null or position > $4::bigint)
      order by position ${forward ? "asc" : "desc"}
      limit $5::int`,
    [
      inThread ? where.threadId : where.channelId,
      from.before ?? null,
      from.after ?? null,
      size + 1,
    ],
  );
  const more = messages.length > size;
  if (more) messages.splice(forward ? size : 0, 1);
  return {
    messages,
    // Going one way says nothing new about the other.
    earlier: forward ? true : more,
    later: forward ? more : from.before !== undefined,
  };
}

/** The message above a thread, and the thread's answers. */
export async function loadThread(
  userId: string,
  channelId: string,
  threadId: string,
  before?: number,
): Promise<(PageView & { above: MessageView }) | null> {
  const [[above], page] = await Promise.all([
    messagesById(userId, [threadId]),
    loadPage(userId, { threadId }, { before }),
  ]);
  if (!above || above.threadId || above.channelId !== channelId) return null;
  return { above, ...page };
}

/**
 * A channel as it opens: at its end, or at the message a link leads to. A
 * link to an answer opens the channel at the message above its thread.
 */
export async function openRoom(
  userId: string,
  channelId: string,
  targetId?: string | null,
): Promise<RoomView> {
  const clock = await channelClock(userId);
  const [{ readTo, wasAway }, [target]] = await Promise.all([
    lastRead(userId, channelId),
    targetId ? messagesById(userId, [targetId]) : [],
  ]);
  const known = target?.channelId === channelId ? target : null;
  const above = known?.threadId
    ? (await messagesById(userId, [known.threadId]))[0]
    : known;
  const [page, answered] = await Promise.all([
    above
      ? roomAround(userId, channelId, above.position)
      : loadPage(userId, { channelId }),
    threadsWithNews(userId, channelId, readTo),
  ]);
  return {
    channelId,
    rev: clock?.rev ?? 0,
    readTo,
    wasAway,
    ...page,
    answered,
    target: known
      ? { id: known.id, threadId: known.threadId }
      : targetId
        ? "gone"
        : null,
  };
}

/** How far a person has read, and whether they were away after that. */
async function lastRead(userId: string, channelId: string) {
  const [row] = await queryAs<{
    read_to: string | number;
    was_away: boolean;
  }>(
    userId,
    `select coalesce(r.read_to, 0) as read_to,
            exists (
              select 1 from osirus.team_absences a
               where a.team_id = c.team_id and a.user_id = $2::uuid
                 -- Without a word it ends with its last day.
                 and coalesce(a.ended_at,
                              (a.until + 1)::timestamp
                                at time zone 'Europe/Berlin')
                     > news.created_at
            ) as was_away
       from osirus.team_channels c
       left join osirus.team_channel_reads r
              on r.channel_id = c.id and r.user_id = $2::uuid
       left join lateral (
         select m.created_at from osirus.team_messages m
          where m.channel_id = c.id and m.position > coalesce(r.read_to, 0)
            and m.deleted_at is null
            and case m.author_kind
                  when 'ai' then m.answer_state = 'done'
                  else m.author_id is distinct from $2::uuid
                end
          order by m.position
          limit 1
       ) news on true
      where c.id = $1::uuid`,
    [channelId, userId],
  );
  return {
    readTo: Number(row?.read_to ?? 0),
    wasAway: Boolean(row?.was_away),
  };
}

async function roomAround(
  userId: string,
  channelId: string,
  position: number,
): Promise<PageView> {
  const [before, from] = await Promise.all([
    loadPage(userId, { channelId }, { before: position }, BEFORE_TARGET),
    loadPage(
      userId,
      { channelId },
      { after: position - 1 },
      PAGE - BEFORE_TARGET,
    ),
  ]);
  return {
    messages: [...before.messages, ...from.messages],
    earlier: before.earlier,
    later: from.later,
  };
}

/**
 * The messages whose threads have something for this person: answers they
 * have not read, or a mention they have not seen there. Reading a channel to
 * its end does not open its threads, so a mention stays until one does.
 */
const threadsWithNews = (userId: string, channelId: string, readTo: number) =>
  messagesWhere(
    userId,
    `select news.thread_id as id
       from (
         (select a.thread_id, a.position
            from osirus.team_messages a
           where a.channel_id = $2::uuid and a.position > $3::bigint
             and a.thread_id is not null and a.deleted_at is null
             and case a.author_kind
                   when 'ai' then a.answer_state = 'done'
                   else a.author_id is distinct from $1::uuid
                 end
           order by a.position desc
           limit 300)
         union all
         select a.thread_id, a.position
           from osirus.notifications n
           join osirus.team_messages a on a.id = n.team_message_id
          where n.user_id = $1::uuid and n.kind = 'team_mention'
            and n.read_at is null and a.channel_id = $2::uuid
            and a.thread_id is not null
       ) news
      group by news.thread_id
      order by max(news.position) desc
      limit ${MOST_ANSWERED}`,
    [channelId, readTo],
  );

// What is new -------------------------------------------------------------------

/**
 * What changed for a person since a number they have. While nothing happened
 * this is one row found by its key; otherwise the changed messages of the
 * open channel by their index, and the numbers of the channels touched.
 *
 * Null when the person is in no team any more.
 */
export async function changesSince(
  userId: string,
  asked: {
    since: number;
    channelId: string | null;
    /** The numbers of every channel, touched or not. */
    all: boolean;
  },
): Promise<ChangesView | null> {
  const clock = await channelClock(userId);
  if (!clock) return null;
  const { teamId, rev } = clock;
  const nothing: ChangesView = {
    teamId,
    rev,
    reset: false,
    messages: [],
    channels: [],
    people: null,
  };
  if (rev === asked.since && !asked.all) return nothing;
  // Further ahead than its team, or far behind: not worth catching up.
  const lost = asked.since > rev || rev - asked.since > MOST_CHANGES * 10;
  const [messages, channels, people] = await Promise.all([
    lost || !asked.channelId || rev === asked.since
      ? []
      : messagesWhere(
          userId,
          `select id from osirus.team_messages
            where team_id = $2::uuid and changed > $3::bigint
              and channel_id = $4::uuid
            order by changed
            limit ${MOST_CHANGES + 1}`,
          [teamId, asked.since, asked.channelId],
        ),
    listChannels(
      userId,
      teamId,
      lost || asked.all ? {} : { changedSince: asked.since },
    ),
    lost || clock.people > asked.since ? loadPeople(userId, teamId) : null,
  ]);
  const reset = lost || messages.length > MOST_CHANGES;
  return {
    teamId,
    rev,
    reset,
    messages: reset ? [] : messages,
    channels,
    people,
  };
}

// Writing --------------------------------------------------------------------------

export type Words = {
  body: string;
  /** The colleagues it names. */
  named: string[];
  /** It calls on everyone; counts only from somebody who may. */
  everyone: boolean;
  asksAi: boolean;
  /** The line in the inbox of whoever it is addressed to. */
  notice: string;
};

export type PostOutcome =
  | { kind: "posted"; id: string; answerId: string | null }
  | { kind: "no_channel" | "no_thread" | "no_seat" | "archived" };

export async function postMessage(
  userId: string,
  input: Words & { channelId: string; threadId: string | null; key: string },
): Promise<PostOutcome> {
  const [row] = await queryAs<{
    outcome: PostOutcome["kind"];
    message: string | null;
    answer: string | null;
  }>(
    userId,
    `select * from osirus.post_team_message(
       $1::uuid, $2::uuid, $3, $4::uuid, $5::uuid[], $6::boolean, $7::boolean,
       $8)`,
    [
      input.channelId,
      input.threadId,
      input.body,
      input.key,
      input.named,
      input.everyone,
      input.asksAi,
      input.notice,
    ],
  );
  return row!.outcome === "posted"
    ? { kind: "posted", id: row!.message!, answerId: row!.answer }
    : { kind: row!.outcome };
}

export type EditOutcome =
  | { kind: "edited"; answerId: string | null }
  | { kind: "no_message" | "no_seat" | "archived" };

export async function editMessage(
  userId: string,
  messageId: string,
  input: Words,
): Promise<EditOutcome> {
  const [row] = await queryAs<{
    outcome: EditOutcome["kind"];
    answer: string | null;
  }>(
    userId,
    `select * from osirus.edit_team_message(
       $1::uuid, $2, $3::uuid[], $4::boolean, $5::boolean, $6)`,
    [
      messageId,
      input.body,
      input.named,
      input.everyone,
      input.asksAi,
      input.notice,
    ],
  );
  return row!.outcome === "edited"
    ? { kind: "edited", answerId: row!.answer }
    : { kind: row!.outcome };
}

/** Take a message back: one's own, or anyone's as an admin. */
export async function deleteMessage(userId: string, messageId: string) {
  const [row] = await queryAs<{ gone: boolean }>(
    userId,
    "select osirus.delete_team_message($1::uuid) as gone",
    [messageId],
  );
  return Boolean(row?.gone);
}

/** Everything up to a number was seen: in the channel, or in one thread. */
export async function markRead(
  userId: string,
  channelId: string,
  to: number,
  threadId: string | null,
) {
  await queryAs(
    userId,
    "select osirus.read_team_channel($1::uuid, $2::bigint, $3::uuid)",
    [channelId, to, threadId],
  );
}

// Searching ------------------------------------------------------------------------

/** The messages with all these words, newest first. */
export async function searchMessages(
  userId: string,
  text: string,
  before: number | null,
): Promise<{ hits: SearchHit[]; more: boolean }> {
  const rows = await queryAs<{
    id: string;
    channel_id: string;
    thread_id: string | null;
    author_kind: "person" | "ai";
    author_id: string | null;
    position: string | number;
    created_at: string | Date;
    marked: string;
  }>(
    userId,
    "select * from osirus.search_team_messages($1, $2::bigint, $3::int)",
    [text, before, HITS + 1],
  );
  return {
    hits: rows.slice(0, HITS).map((row) => ({
      id: row.id,
      channelId: row.channel_id,
      threadId: row.thread_id,
      position: Number(row.position),
      authorId: row.author_id,
      byAi: row.author_kind === "ai",
      createdAt: iso(row.created_at),
      excerpt: excerpt(row.marked),
    })),
    more: rows.length > HITS,
  };
}
