import type { Route } from "next";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ChannelsFrame } from "@/components/team/channels/channels-frame";
import { ChannelsProvider } from "@/components/team/channels/hub";
import { TeamFrame } from "@/components/team/team-frame";
import { requireProductSession } from "@/lib/product/session";
import { openChannels } from "@/lib/teams/channel-store";
import { teamOf } from "@/lib/teams/store";

export const dynamic = "force-dynamic";

/** What stays while one moves from channel to channel: the list of them. */
export default async function TeamChannelsLayout({
  children,
}: {
  children: ReactNode;
}) {
  const { identity } = await requireProductSession();
  const team = await teamOf(identity.userId);
  if (!team) redirect("/app/team" as Route);
  return (
    <TeamFrame team={team} current="channels" fill>
      <ChannelsProvider
        key={team.id}
        team={team}
        start={await openChannels(identity.userId, team.id)}
      >
        <ChannelsFrame>{children}</ChannelsFrame>
      </ChannelsProvider>
    </TeamFrame>
  );
}
