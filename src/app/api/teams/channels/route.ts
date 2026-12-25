import { guardWrite, json } from "@/lib/product/api";
import { workingTeam } from "@/lib/teams/api";
import { CHANNEL_REFUSED } from "@/lib/teams/channel-api";
import { createChannelSchema } from "@/lib/teams/channel-input";
import { createChannel } from "@/lib/teams/channel-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Open a channel for the caller's team. */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema: createChannelSchema,
    route: "teams.channel.create",
    limit: 10,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const created = await createChannel(userId, found.team.id, guard.body);
  if ("refused" in created) return CHANNEL_REFUSED[created.refused]();
  return json({ channel: { id: created.id } }, 201);
}
