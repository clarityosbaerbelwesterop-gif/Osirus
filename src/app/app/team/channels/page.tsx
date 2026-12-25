import type { Metadata } from "next";
import { OpenChannel, type ChannelQuery } from "./open-channel";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Kanäle" };

/** The team's conversation, open at the channel that is for everybody. */
export default function TeamChannelsPage({
  searchParams,
}: {
  searchParams: ChannelQuery;
}) {
  return <OpenChannel channelId={null} query={searchParams} />;
}
