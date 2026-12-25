import { isUuid } from "@/lib/gateway/threads";
import { guardWrite, json } from "@/lib/product/api";
import { NO_CHANNEL } from "@/lib/teams/channel-api";
import { readSchema } from "@/lib/teams/channel-input";
import { markRead } from "@/lib/teams/channel-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ channelId: string }> };

/** Everything up to a place was seen. Changes nothing in a foreign channel. */
export async function POST(request: Request, { params }: Context) {
  const guard = await guardWrite(request, {
    schema: readSchema,
    route: "teams.channel.read",
    limit: 120,
  });
  if (!guard.ok) return guard.response;
  const { channelId } = await params;
  if (!isUuid(channelId)) return NO_CHANNEL();
  const { to, threadId } = guard.body;
  await markRead(guard.identity.userId, channelId, to, threadId);
  return json({ read: true });
}
