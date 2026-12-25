import { json } from "@/lib/product/api";
import { loadAuthUser } from "@/lib/product/session";
import { NO_TEAM } from "@/lib/teams/api";
import { changesQuery, queryOf } from "@/lib/teams/channel-input";
import { changesSince } from "@/lib/teams/channel-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * What is new in the caller's channels since a number. Every open page asks
 * this every few seconds, so it does no more than it has to: who is asking
 * comes from the session alone, and while nothing happened the answer is one
 * row found by its key.
 */
export async function GET(request: Request) {
  const user = await loadAuthUser();
  if (!user) return json({ error: "unauthorized" }, 401);
  const query = queryOf(request, changesQuery);
  if (!query) return json({ error: "invalid_request" }, 400);
  const changes = await changesSince(user.id, {
    since: query.since,
    channelId: query.channel ?? null,
    all: query.all === "1",
  });
  return changes ? json(changes) : NO_TEAM();
}
