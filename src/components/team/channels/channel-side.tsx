"use client";

import { ChevronRight, Hash, Plus, Search } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useMemo, useState } from "react";
import {
  CHANNEL_LIMITS,
  UNREAD_COUNTED,
  type ChannelView,
} from "@/lib/teams/channel-types";
import { canWork } from "@/lib/teams/types";
import { ChannelForm } from "./channel-form";
import { SearchResults } from "./channel-search";
import { useHub } from "./hub";

/** From so many letters on it is a search. */
const LEAST_SEARCHED = 2;

const byName = (a: ChannelView, b: ChannelView) =>
  Number(b.general) - Number(a.general) || a.name.localeCompare(b.name, "de");

/** The team's channels, and a search through what was written in them. */
export function ChannelSide({ onChosen }: { onChosen?: () => void }) {
  const [text, setText] = useState("");
  const query = text.trim();
  return (
    <>
      <div className="channel-search">
        <Search size={15} aria-hidden="true" />
        <input
          className="input"
          type="search"
          aria-label="In allen Kanälen suchen"
          placeholder="Suchen"
          autoComplete="off"
          maxLength={CHANNEL_LIMITS.search}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      {query.length >= LEAST_SEARCHED ? (
        <SearchResults query={query} onChosen={onChosen} />
      ) : (
        <ChannelList onChosen={onChosen} />
      )}
    </>
  );
}

function ChannelList({ onChosen }: { onChosen?: () => void }) {
  const { team, channels } = useHub();
  const { channelId } = useParams<{ channelId?: string }>();
  const [creating, setCreating] = useState(false);
  const sorted = useMemo(() => [...channels].sort(byName), [channels]);
  const archived = sorted.filter((one) => one.archived);
  // Without one in the address it is the general one.
  const current = channelId ?? sorted.find((one) => one.general)?.id;
  const links = (some: ChannelView[]) => (
    <ul className="channel-links">
      {some.map((one) => (
        <li key={one.id}>
          <ChannelLink
            channel={one}
            current={one.id === current}
            onChosen={onChosen}
          />
        </li>
      ))}
    </ul>
  );
  return (
    <nav className="channel-list" aria-label="Kanäle">
      {links(sorted.filter((one) => !one.archived))}
      {canWork(team) ? (
        <button
          type="button"
          className="channel-link"
          aria-haspopup="dialog"
          onClick={() => setCreating(true)}
        >
          <Plus size={15} aria-hidden="true" />
          Neuer Kanal
        </button>
      ) : null}
      {archived.length ? (
        <details
          className="disclosure channel-archive"
          open={archived.some((one) => one.id === current)}
        >
          <summary>
            <ChevronRight size={14} aria-hidden="true" className="chevron" />
            Archiviert
            <span className="count count-quiet">{archived.length}</span>
          </summary>
          {links(archived)}
        </details>
      ) : null}
      <ChannelForm
        open={creating}
        onOpenChange={setCreating}
        onCreated={onChosen}
      />
    </nav>
  );
}

function ChannelLink({
  channel,
  current,
  onChosen,
}: {
  channel: ChannelView;
  current: boolean;
  onChosen?: () => void;
}) {
  // What is new in the open channel stands before one's eyes. A mention may
  // be in one of its threads.
  const unread = current ? 0 : channel.unread;
  return (
    <Link
      className="channel-link"
      href={
        (channel.general
          ? "/app/team/channels"
          : `/app/team/channels/${channel.id}`) as Route
      }
      aria-current={current ? "page" : undefined}
      data-unread={unread || channel.mentions ? true : undefined}
      onClick={onChosen}
    >
      <Hash size={15} aria-hidden="true" />
      <span className="truncate">{channel.name}</span>
      {channel.mentions ? (
        <span className="count">
          <span aria-hidden="true">@{channel.mentions}</span>
          <span className="sr-only">
            {channel.mentions === 1
              ? "Du wurdest erwähnt"
              : `Du wurdest ${channel.mentions}-mal erwähnt`}
          </span>
        </span>
      ) : unread ? (
        <span className="count count-quiet">
          {unread >= UNREAD_COUNTED ? "99+" : unread}
          <span className="sr-only"> ungelesen</span>
        </span>
      ) : null}
    </Link>
  );
}
