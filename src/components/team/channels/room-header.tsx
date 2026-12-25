"use client";

import { Hash, Menu, PencilLine } from "lucide-react";
import { useState, type ReactNode } from "react";
import { mayChangeChannel, type ChannelView } from "@/lib/teams/channel-types";
import { canWork } from "@/lib/teams/types";
import { Badge } from "../../ui/badge";
import { IconButton } from "../../ui/icon-button";
import { ChannelForm } from "./channel-form";
import { useShowList } from "./channels-frame";
import { useHub } from "./hub";

/** The name of the open channel, what it is for, and the way to the others. */
export function RoomHeader({
  id,
  channel,
  children,
}: {
  /** Of the heading: the channel is named by it. */
  id: string;
  channel: ChannelView;
  /** What else can be done here. */
  children?: ReactNode;
}) {
  const { team, channels } = useHub();
  const showList = useShowList();
  const [changing, setChanging] = useState(false);
  const elsewhere = channels.some(
    (one) => one.id !== channel.id && (one.unread > 0 || one.mentions > 0),
  );
  return (
    <header className="channel-head">
      <span className="channel-list-button">
        <IconButton
          label={elsewhere ? "Kanäle, Neues in anderen" : "Kanäle"}
          icon={Menu}
          tooltip={false}
          aria-haspopup="dialog"
          onClick={showList}
        />
        {elsewhere ? <span className="topbar-dot" aria-hidden="true" /> : null}
      </span>
      <div className="channel-head-text">
        <h2 id={id}>
          <Hash size={16} aria-hidden="true" />
          <span className="truncate" title={channel.name}>
            {channel.name}
          </span>
          {channel.archived ? <Badge>Archiviert</Badge> : null}
        </h2>
        {channel.purpose ? (
          <p className="subtle truncate" title={channel.purpose}>
            {channel.purpose}
          </p>
        ) : null}
      </div>
      {children}
      {!channel.archived &&
      canWork(team) &&
      mayChangeChannel(channel, team.me) ? (
        <>
          <IconButton
            label="Kanal ändern"
            icon={PencilLine}
            aria-haspopup="dialog"
            onClick={() => setChanging(true)}
          />
          <ChannelForm
            channel={channel}
            open={changing}
            onOpenChange={setChanging}
          />
        </>
      ) : null}
    </header>
  );
}
