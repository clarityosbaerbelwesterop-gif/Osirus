import "server-only";
import type { ProductIdentity } from "../auth/bootstrap";
import { queryAs, querySystem } from "../db/client";
import { loadPeople } from "./channel-store";
import type { PeopleView } from "./channel-types";
import type { TaskView } from "./task-types";
import { countOpenTasks, listTasks } from "./tasks";
import type { Said } from "./transcript";

// What the AI has been asked in the channels: taking a question, what it is
// told about it, and saying how it went. Taking and settling runs as the
// system, by the rules in the functions of migration 053. What the AI gets to
// read is read as the person who asked: it knows nothing they could not look
// up themselves.

/** Messages the AI reads before the question. */
const READ_BEFORE = 40;
/** Open tasks it is told by name; of the rest it knows how many. */
const TOLD_TASKS = 60;

/** Everyone with a question to take up now. */
export async function dueAnswers(): Promise<string[]> {
  const rows = await querySystem<{ person: string }>(
    "select person from osirus.due_team_answers()",
  );
  return rows.map((row) => row.person);
}

export type AnswerClaim =
  | { kind: "none" }
  /** Another worker is on it, or a second try is to come. */
  | { kind: "wait"; seconds: number }
  | { kind: "claimed"; answerId: string; attempt: number };

/** Take a person's next question. */
export async function claimAnswer(askerId: string): Promise<AnswerClaim> {
  const [row] = await querySystem<{
    outcome: AnswerClaim["kind"];
    answer: string | null;
    attempt: number;
    seconds: number;
  }>("select * from osirus.claim_team_answer($1::uuid)", [askerId]);
  if (!row || row.outcome === "none") return { kind: "none" };
  if (row.outcome === "wait") return { kind: "wait", seconds: row.seconds };
  return { kind: "claimed", answerId: row.answer!, attempt: row.attempt };
}

/** Everything the AI is told about a question. */
export type AnswerWork = {
  /** Whose budget or own key the call runs on. */
  identity: ProductIdentity;
  teamName: string;
  channel: { name: string; purpose: string };
  question: Said;
  /** What was said before it: in its thread, or in the channel. */
  before: { inThread: boolean; said: Said[] };
  tasks: { open: TaskView[]; count: number };
  people: PeopleView;
};

export async function loadAnswerWork(
  askerId: string,
  answerId: string,
): Promise<AnswerWork | null> {
  const [row] = await queryAs<{
    organization_id: string;
    workspace_id: string;
    team_id: string;
    team_name: string;
    channel_id: string;
    channel_name: string;
    purpose: string;
    thread_id: string | null;
    position: string | number;
    body: string;
    created_at: string | Date;
  }>(
    askerId,
    `select home.organization_id, home.workspace_id, q.team_id,
            team.name as team_name, q.channel_id, c.name as channel_name,
            c.purpose, q.thread_id, q.position, q.body, q.created_at
       from osirus.team_messages a
       join osirus.team_messages q on q.id = a.question_id
       join osirus.team_channels c on c.id = q.channel_id
       join osirus.teams team on team.id = q.team_id
       join lateral (
         select organization_id, workspace_id
           from osirus.workspace_memberships
          where user_id = $1::uuid order by created_at limit 1
       ) home on true
      where a.id = $2::uuid and a.author_id = $1::uuid
        and q.deleted_at is null`,
    [askerId, answerId],
  );
  if (!row) return null;
  const [said, open, { all }, people] = await Promise.all([
    saidBefore(askerId, row),
    listTasks(askerId, row.team_id, { done: false }),
    countOpenTasks(askerId, row.team_id),
    loadPeople(askerId, row.team_id),
  ]);
  return {
    identity: {
      userId: askerId,
      organizationId: row.organization_id,
      workspaceId: row.workspace_id,
      workspaceName: "",
    },
    teamName: row.team_name,
    channel: { name: row.channel_name, purpose: row.purpose },
    question: {
      authorId: askerId,
      byAi: false,
      body: row.body,
      createdAt: new Date(row.created_at).toISOString(),
    },
    before: { inThread: row.thread_id !== null, said },
    tasks: { open: open.slice(0, TOLD_TASKS), count: all },
    people,
  };
}

/**
 * The latest that was said before a question, oldest first: the message above
 * its thread and the answers there, or the messages of the channel.
 */
async function saidBefore(
  askerId: string,
  question: {
    channel_id: string;
    thread_id: string | null;
    position: string | number;
  },
): Promise<Said[]> {
  const { channel_id, thread_id, position } = question;
  const rows = await queryAs<{
    author_id: string | null;
    author_kind: "person" | "ai";
    body: string;
    created_at: string | Date;
  }>(
    askerId,
    `select * from (
       select m.position, m.author_id, m.author_kind, m.body, m.created_at
         from osirus.team_messages m
        where ${thread_id ? "(m.thread_id = $1::uuid or m.id = $1::uuid)" : "m.channel_id = $1::uuid and m.thread_id is null"}
          and m.position < $2::bigint and m.deleted_at is null
          and coalesce(m.answer_state, 'done') = 'done'
        order by (m.thread_id is null and $3::boolean) desc, m.position desc
        limit ${READ_BEFORE}
     ) latest
     order by position`,
    [thread_id ?? channel_id, Number(position), thread_id !== null],
  );
  return rows.map((row) => ({
    authorId: row.author_id,
    byAi: row.author_kind === "ai",
    body: row.body,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}

/** Not stopped meanwhile, and whoever asked is still in the team. */
export async function answerAwaited(askerId: string, answerId: string) {
  const rows = await queryAs(
    askerId,
    `select 1 from osirus.team_messages
      where id = $1::uuid and answer_state = 'working'`,
    [answerId],
  );
  return rows.length > 0;
}

export type AnswerResult =
  | { kind: "answer"; text: string }
  /** The budget of whoever asked is used up. */
  | { kind: "refused" }
  | { kind: "failed" }
  /** This attempt got nowhere; one more then. */
  | { kind: "again"; again: Date };

export type AnswerEnd =
  | "done"
  | "refused"
  | "failed"
  | "waiting"
  /** The claim had ended, or the answer was stopped; nothing was written. */
  | "lost";

/** Say how a claimed question went. */
export async function finishAnswer(
  claim: { answerId: string; attempt: number },
  result: AnswerResult,
): Promise<AnswerEnd> {
  const [row] = await querySystem<{ ended: AnswerEnd }>(
    `select osirus.finish_team_answer($1::uuid, $2::int, $3, $4,
                                      $5::timestamptz) as ended`,
    [
      claim.answerId,
      claim.attempt,
      result.kind,
      result.kind === "answer" ? result.text : null,
      result.kind === "again" ? result.again.toISOString() : null,
    ],
  );
  return row?.ended ?? "lost";
}

/** Stop an answer that is being written: only for whoever asked. */
export async function stopAnswer(userId: string, answerId: string) {
  await queryAs(userId, "select osirus.stop_team_answer($1::uuid)", [answerId]);
}

/** Have the AI try once more, after an answer that did not come. */
export async function repeatAnswer(
  userId: string,
  answerId: string,
): Promise<"asked" | "no_message" | "no_seat" | "archived"> {
  const [row] = await queryAs<{
    outcome: "asked" | "no_message" | "no_seat" | "archived";
  }>(userId, "select osirus.repeat_team_answer($1::uuid) as outcome", [
    answerId,
  ]);
  return row!.outcome;
}
