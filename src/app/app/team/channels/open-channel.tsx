import { Hash } from "lucide-react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { cache } from "react";
import { ChannelRoom } from "@/components/team/channels/room";
import { EmptyState } from "@/components/ui/empty-state";
import { isUuid } from "@/lib/gateway/threads";
import { requireProductSession } from "@/lib/product/session";
import { channelOf, generalChannel, openRoom } from "@/lib/teams/channel-store";
import { teamOf } from "@/lib/teams/store";

// The general channel is the page of the tab, every other has its own
// address. Both open the same way.

export type ChannelQuery = Promise<{ nachricht?: string | string[] }>;

/** The channel as the person may see it, once per request. */
const load = cache(async (channelId: string | null) => {
  const { identity } = await requireProductSession();
  const { userId } = identity;
  const team = await teamOf(userId);
  if (!team) return { userId, channel: null };
  if (channelId === null)
    return { userId, channel: await generalChannel(userId, team.id) };
  return {
    userId,
    channel: isUuid(channelId)
      ? await channelOf(userId, team.id, channelId)
      : null,
  };
});

export async function channelMetadata(channelId: string): Promise<Metadata> {
  const { channel } = await load(channelId);
  return { title: channel?.name ?? "Kanäle" };
}

export async function OpenChannel({
  channelId,
  query,
}: {
  /** None for the general channel. */
  channelId: string | null;
  query: ChannelQuery;
}) {
  const [{ userId, channel }, { nachricht }] = await Promise.all([
    load(channelId),
    query,
  ]);
  if (!channel)
    return (
      <EmptyState
        icon={Hash}
        title="Diesen Kanal gibt es nicht"
        action={
          <Link
            className="btn btn-secondary btn-sm"
            href={"/app/team/channels" as Route}
          >
            Zu „Allgemein“
          </Link>
        }
      >
        Der Link ist nicht vollständig, oder der Kanal gehört nicht zu deinem
        Team.
      </EmptyState>
    );
  const target =
    typeof nachricht === "string" && isUuid(nachricht) ? nachricht : null;
  return (
    <ChannelRoom
      // Another message to go to is another way of opening the channel.
      key={`${channel.id}:${target ?? ""}`}
      channel={channel}
      room={await openRoom(userId, channel.id, target)}
    />
  );
}
