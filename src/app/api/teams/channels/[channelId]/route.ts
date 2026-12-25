import { isUuid } from "@/lib/gateway/threads";
import { guardWrite, json } from "@/lib/product/api";
import { refuse, workingTeam } from "@/lib/teams/api";
import { CHANNEL_REFUSED, NO_CHANNEL } from "@/lib/teams/channel-api";
import { changeChannelSchema } from "@/lib/teams/channel-input";
import { changeChannel, channelOf } from "@/lib/teams/channel-store";
import { mayChangeChannel } from "@/lib/teams/channel-types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ channelId: string }> };

/** Rename a channel, say what it is for, archive it or open it again. */
export async function PATCH(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: changeChannelSchema,
    route: "teams.channel.change",
    limit: 20,
  });
  if (!guard.ok) return guard.response;
  const { userId } = guard.identity;
  const found = await workingTeam(userId);
  if (!found.ok) return found.response;
  const { team } = found;
  const { channelId } = await params;
  const channel = isUuid(channelId)
    ? await channelOf(userId, team.id, channelId)
    : null;
  if (!channel) return NO_CHANNEL();
  if (channel.general)
    return refuse(
      403,
      "general",
      "„Allgemein“ bleibt, wie er ist: Dort erreichst du immer das ganze Team.",
    );
  if (!mayChangeChannel(channel, team.me))
    return refuse(
      403,
      "not_yours",
      "Das darf, wer den Kanal angelegt hat, und die Leitung und Verwaltung des Teams.",
    );
  const changed = await changeChannel(userId, team.id, channelId, guard.body);
  if (typeof changed === "object") return CHANNEL_REFUSED[changed.refused]();
  if (!changed) return NO_CHANNEL();
  return json({ channel: await channelOf(userId, team.id, channelId) });
}
