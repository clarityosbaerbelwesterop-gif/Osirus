import { guardRead, json } from "@/lib/product/api";
import { callersTeam } from "@/lib/teams/api";
import { queryOf, searchQuery } from "@/lib/teams/channel-input";
import { searchMessages } from "@/lib/teams/channel-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Search what was written in all channels of the caller's team. */
export async function GET(request: Request) {
  const guard = await guardRead({ route: "teams.channel.search", limit: 40 });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await callersTeam(userId);
  if (!found.ok) return found.response;
  const query = queryOf(request, searchQuery);
  if (!query) return json({ error: "invalid_request" }, 400);
  return json(await searchMessages(userId, query.q, query.before ?? null));
}
