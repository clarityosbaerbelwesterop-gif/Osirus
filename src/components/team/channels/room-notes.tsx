"use client";

import { useState, type ReactNode } from "react";
import { mayChangeChannel, type ChannelView } from "@/lib/teams/channel-types";
import { canWork } from "@/lib/teams/types";
import { Button } from "../../ui/button";
import { teamRequest } from "../request";
import { useHub } from "./hub";

/** One line above the messages, with at most one thing to do about it. */
export function RoomBar({
  children,
  action,
  onAction,
  busy,
}: {
  children: ReactNode;
  action?: string;
  onAction?: () => void;
  busy?: boolean;
}) {
  return (
    <div className="channel-bar" role="status">
      <p>{children}</p>
      {action ? (
        <Button size="sm" disabled={busy} onClick={onAction}>
          {action}
        </Button>
      ) : null}
    </div>
  );
}

/** In place of the field, for whoever cannot write here: why, and what helps. */
export function ReadOnly({ channel }: { channel: ChannelView }) {
  const { team, put, over } = useHub();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The line above the messages says it already.
  if (over !== null) return null;

  const reopen = async () => {
    setBusy(true);
    const answer = await teamRequest<{ channel: ChannelView }>(
      `/api/teams/channels/${channel.id}`,
      "PATCH",
      { archived: false },
    );
    setBusy(false);
    if (answer.ok) put(answer.body.channel);
    else setError(answer.message);
  };
  const works = canWork(team);
  return (
    <div className="channel-readonly">
      <p>
        {channel.archived
          ? "Dieser Kanal ist archiviert. Alles bleibt lesbar, Neues kommt nicht mehr dazu."
          : team.state === "active"
            ? "Zum Schreiben brauchst du einen Platz im Team. Lesen kannst du alles."
            : "Das Team ruht gerade. Alles bleibt lesbar, schreiben kann niemand."}
      </p>
      {channel.archived && works && mayChangeChannel(channel, team.me) ? (
        <Button size="sm" disabled={busy} onClick={() => void reopen()}>
          Wieder öffnen
        </Button>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
