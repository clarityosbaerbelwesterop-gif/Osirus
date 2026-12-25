import { ChannelsFrame } from "@/components/team/channels/channels-frame";
import { ChannelsProvider } from "@/components/team/channels/hub";
import { ChannelRoom } from "@/components/team/channels/room";
import { TeamFrame } from "@/components/team/team-frame";
import type { ChannelFixtureData } from "./channel-data";

/** A team's channels as the pages show them, with a made-up conversation. */
export function ChannelFixture({
  data: { team, start, channel, room },
}: {
  /** Made on the server: its times count back from now. */
  data: ChannelFixtureData;
}) {
  return (
    <TeamFrame team={team} current="channels" fill>
      <ChannelsProvider team={team} start={start}>
        <ChannelsFrame>
          <ChannelRoom channel={channel} room={room} />
        </ChannelsFrame>
      </ChannelsProvider>
    </TeamFrame>
  );
}
