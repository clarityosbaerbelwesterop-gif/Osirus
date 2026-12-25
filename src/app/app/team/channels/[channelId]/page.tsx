import type { Metadata } from "next";
import {
  channelMetadata,
  OpenChannel,
  type ChannelQuery,
} from "../open-channel";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ channelId: string }>;
  searchParams: ChannelQuery;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return channelMetadata((await params).channelId);
}

export default async function TeamChannelPage({ params, searchParams }: Props) {
  return (
    <OpenChannel channelId={(await params).channelId} query={searchParams} />
  );
}
