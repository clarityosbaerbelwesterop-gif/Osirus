import { isUuid } from "@/lib/gateway/threads";
import { guardRead, json } from "@/lib/product/api";
import { callersTeam } from "@/lib/teams/api";
import { NO_MESSAGE } from "@/lib/teams/channel-api";
import { queryOf, threadQuery } from "@/lib/teams/channel-input";
import { loadThread } from "@/lib/teams/channel-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ channelId: string; threadId: string }> };

/** A message with the answers below it, the latest first to come. */
export async function GET(request: Request, { params }: Context) {
  const guard = await guardRead({ route: "teams.thread.open", limit: 120 });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  const { channelId, threadId } = await params;
  const query = queryOf(request, threadQuery);
  if (!query) return json({ error: "invalid_request" }, 400);
  const thread =
    isUuid(channelId) && isUuid(threadId)
      ? await loadThread(userId, channelId, threadId, query.before)
      : null;
  return thread ? json(thread) : NO_MESSAGE();
}
