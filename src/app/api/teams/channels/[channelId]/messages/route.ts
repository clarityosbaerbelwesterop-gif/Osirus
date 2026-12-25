import { isUuid } from "@/lib/gateway/threads";
import { guardRead, guardWrite, json } from "@/lib/product/api";
import { startAnswers } from "@/lib/teams/answer-wake";
import { callersTeam, workingTeam } from "@/lib/teams/api";
import { MESSAGE_REFUSED, NO_CHANNEL, wordsOf } from "@/lib/teams/channel-api";
import {
  postMessageSchema,
  queryOf,
  roomQuery,
} from "@/lib/teams/channel-input";
import {
  channelOf,
  loadPage,
  messagesById,
  openRoom,
  postMessage,
} from "@/lib/teams/channel-store";
import { listMembers } from "@/lib/teams/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// Where no queue delivers, the AI answers in what is left of the request.
export const maxDuration = 300;

type Context = { params: Promise<{ channelId: string }> };

/**
 * The messages of a channel: as it opens, at its end or at a message
 * (?target=), or the ones before or after a place in it.
 */
export async function GET(request: Request, { params }: Context) {
  const guard = await guardRead({ route: "teams.channel.open", limit: 120 });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  const { channelId } = await params;
  const query = queryOf(request, roomQuery);
  if (!query) return json({ error: "invalid_request" }, 400);
  if (
    !isUuid(channelId) ||
    !(await channelOf(userId, found.team.id, channelId))
  )
    return NO_CHANNEL();
  const { before, after, target } = query;
  return json(
    before === undefined && after === undefined
      ? await openRoom(userId, channelId, target)
      : await loadPage(userId, { channelId }, { before, after }),
  );
}

/** Write into a channel, or into a thread of it. */
export async function POST(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: postMessageSchema,
    route: "teams.message.post",
    limit: 60,
    maxBytes: 40_000,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const { team } = found;
  const { channelId } = await params;
  if (!isUuid(channelId)) return NO_CHANNEL();
  const [channel, members] = await Promise.all([
    channelOf(userId, team.id, channelId),
    listMembers(userId, team.id),
  ]);
  if (!channel) return NO_CHANNEL();
  const { body, key, threadId } = guard.body;
  const posted = await postMessage(userId, {
    channelId,
    threadId,
    key,
    ...wordsOf(body, { team, members, channel }),
  });
  if (posted.kind !== "posted") return MESSAGE_REFUSED[posted.kind]();
  const { id, answerId } = posted;
  if (answerId) startAnswers(userId);
  return json(
    { messages: await messagesById(userId, answerId ? [id, answerId] : [id]) },
    201,
  );
}
