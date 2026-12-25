import { isUuid } from "@/lib/gateway/threads";
import { guardWrite, json } from "@/lib/product/api";
import { workingTeam } from "@/lib/teams/api";
import { NO_CHANNEL, RECAP_REFUSED } from "@/lib/teams/channel-api";
import { recapSchema } from "@/lib/teams/channel-input";
import { channelOf } from "@/lib/teams/channel-store";
import { recapChannel } from "@/lib/teams/recap";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

type Context = { params: Promise<{ channelId: string }> };

/** What the caller has missed in a channel, told by the AI to them alone. */
export async function POST(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: recapSchema,
    route: "teams.channel.recap",
    limit: 10,
  });
  if (!guard.ok) return guard.response;
  const { identity, body } = guard;
  const found = await workingTeam(identity.userId);
  if (!found.ok) return found.response;
  const { channelId } = await params;
  const channel = isUuid(channelId)
    ? await channelOf(identity.userId, found.team.id, channelId)
    : null;
  if (!channel) return NO_CHANNEL();
  const recap = await recapChannel({
    identity,
    teamId: found.team.id,
    channel,
    after: body.after,
    stop: request.signal,
  });
  if (recap.kind !== "told") return RECAP_REFUSED[recap.kind]();
  const { text, read, more } = recap;
  return json({ text, read, more });
}
