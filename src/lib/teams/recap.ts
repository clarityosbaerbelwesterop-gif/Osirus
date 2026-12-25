import "server-only";
import { randomBytes } from "node:crypto";
import type { ProductIdentity } from "../auth/bootstrap";
import { queryAs } from "../db/client";
import { modelAccessForUser } from "../gateway/access";
import { botAnswer } from "../gateway/answer";
import { loadPeople } from "./channel-store";
import { plainLine, shortened } from "./channel-text";
import {
  CHANNEL_LIMITS,
  type ChannelView,
  type PeopleView,
  type RecapView,
} from "./channel-types";
import { plainText } from "./input";
import { recapPrompt } from "./recap-prompt";
import type { Said } from "./transcript";

// "Was war los?": what was written in a channel since a person last read it,
// told by the AI. It is for that person alone: read as them, on their budget
// or their own key, and stored nowhere.

/** The newest messages it reads, when there are more. */
const MOST = 150;
const RECAP_MS = 90_000;
/** As much as one answer in a channel (answer-run.ts). */
const CEILING = { costUsd: 0.15, maxTokens: 8_000 };
/** So much of a message names it beside an answer to it. */
const NAMED_BY = 80;

/** What a person has not read of a channel. */
export type Unread = {
  readerId: string;
  channel: Pick<ChannelView, "name" | "purpose">;
  people: PeopleView;
  /** Oldest first, the answers in threads among them. */
  said: Said[];
};

export type Recap =
  | ({ kind: "told" } & RecapView)
  /** Nobody else has written anything since, or it is gone again. */
  | { kind: "nothing" }
  /** The person's budget is used up. */
  | { kind: "refused" }
  | { kind: "failed" };

export async function recapChannel(input: {
  identity: ProductIdentity;
  teamId: string;
  channel: ChannelView;
  /** The person has read up to here. */
  after: number;
  /** They no longer wait for it. */
  stop: AbortSignal;
}): Promise<Recap> {
  const { identity, channel } = input;
  const { userId } = identity;
  const [{ said, more }, people] = await Promise.all([
    saidSince(userId, channel.id, input.after),
    loadPeople(userId, input.teamId),
  ]);
  if (!said.some((one) => one.byAi || one.authorId !== userId))
    return { kind: "nothing" };
  const prompt = recapPrompt(
    { readerId: userId, channel, people, said },
    {
      now: new Date(),
      // Not to be guessed by whoever writes in the channel.
      mark: `=== ${randomBytes(6).toString("hex")} ===`,
    },
  );
  const answer = await botAnswer({
    identity,
    user: { email: null },
    bot: null,
    content: prompt.text,
    surface: "team",
    signal: AbortSignal.timeout(RECAP_MS),
    stop: input.stop,
    access: await modelAccessForUser(userId),
    ceiling: CEILING,
  });
  if ("error" in answer)
    return { kind: answer.error === "quota_exhausted" ? "refused" : "failed" };
  const text = plainText(answer.text).slice(0, CHANNEL_LIMITS.answer);
  if (!text) return { kind: "failed" };
  return {
    kind: "told",
    text,
    read: prompt.read,
    more: more || prompt.read < said.length,
  };
}

/** The newest messages behind a place, in the channel and in its threads. */
async function saidSince(
  userId: string,
  channelId: string,
  after: number,
): Promise<{ said: Said[]; more: boolean }> {
  const rows = await queryAs<{
    author_id: string | null;
    author_kind: "person" | "ai";
    body: string;
    created_at: string | Date;
    thread_id: string | null;
    above: string | null;
  }>(
    userId,
    `select m.author_id, m.author_kind, m.body, m.created_at, m.thread_id,
            above.body as above
       from osirus.team_messages m
       left join osirus.team_messages above on above.id = m.thread_id
      where m.channel_id = $1::uuid and m.position > $2::bigint
        and m.deleted_at is null
        and coalesce(m.answer_state, 'done') = 'done'
      order by m.position desc
      limit ${MOST + 1}`,
    [channelId, after],
  );
  return {
    said: rows
      .slice(0, MOST)
      .toReversed()
      .map((row) => ({
        authorId: row.author_id,
        byAi: row.author_kind === "ai",
        body: row.body,
        createdAt: new Date(row.created_at).toISOString(),
        answers: row.thread_id
          ? shortened(plainLine(row.above ?? ""), NAMED_BY)
          : undefined,
      })),
    more: rows.length > MOST,
  };
}
