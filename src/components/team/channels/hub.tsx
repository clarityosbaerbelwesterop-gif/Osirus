"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type {
  ChangesView,
  ChannelsView,
  ChannelView,
  PeopleView,
} from "@/lib/teams/channel-types";
import type { TeamView } from "@/lib/teams/types";
import { today } from "@/lib/teams/words";
import { teamRequest } from "../request";
import type { Names } from "./message-text";
import { createWatch, type Question, type Reply, type Watch } from "./watch";

// What every channel of the team shares, kept while one moves from one to
// the other: the list with its numbers, the people, and the watch that asks
// what is new.

type Hub = {
  /** With the role and the seat the reader has right now. */
  team: TeamView;
  /** Whose drafts and unsent messages these are (unsent.ts). */
  owner: string;
  channels: ChannelView[];
  /** A channel that was created or changed here. */
  put: (channel: ChannelView) => void;
  /** Everything in a channel was read. */
  clear: (channelId: string) => void;
  watch: Watch;
  /** The last looks went unanswered: something may be missing. */
  behind: boolean;
  /** Why this page has come to its end, once it has. */
  over: string | null;
};

type People = PeopleView & {
  /** Whose names are marked in what somebody writes. */
  names: Names;
  me: TeamView["me"];
  /** The calendar day, as Germany counts it. */
  day: string;
};

const HubContext = createContext<Hub | null>(null);
// Apart from the rest: the numbers in the list change all the time, and no
// message needs to be drawn again for that.
const PeopleContext = createContext<People | null>(null);

function required<T>(value: T | null) {
  if (value === null) throw new Error("Only inside ChannelsProvider");
  return value;
}
export const useHub = () => required(useContext(HubContext));
export const usePeople = () => required(useContext(PeopleContext));

/** An unanswered look is given up after this. */
const LOOK_MS = 15_000;

async function look({ since, channelId, all }: Question): Promise<Reply> {
  const query = new URLSearchParams({ since: String(since) });
  if (channelId) query.set("channel", channelId);
  if (all) query.set("all", "1");
  const answer = await teamRequest<ChangesView>(
    `/api/teams/channels/changes?${query}`,
    "GET",
    undefined,
    { signal: AbortSignal.timeout(LOOK_MS) },
  );
  if (answer.ok) return { kind: "changes", changes: answer.body };
  return answer.error === "unauthorized" || answer.error === "no_team"
    ? { kind: "over", message: answer.message }
    : { kind: "none" };
}

const putInto = (known: ChannelView[], changed: ChannelView[]) => [
  ...known.filter((one) => !changed.some((other) => other.id === one.id)),
  ...changed,
];

export function ChannelsProvider({
  team,
  start,
  children,
}: {
  team: TeamView;
  start: ChannelsView;
  children: ReactNode;
}) {
  const [channels, setChannels] = useState(start.channels);
  const [people, setPeople] = useState(start.people);
  const [behind, setBehind] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  const [day, setDay] = useState(() => today());
  const [watch] = useState(() =>
    createWatch({
      teamId: team.id,
      rev: start.rev,
      ask: look,
      take: (changes) => {
        if (changes.channels.length)
          setChannels((known) => putInto(known, changes.channels));
        if (changes.people) setPeople(changes.people);
      },
      behind: setBehind,
      over: setOver,
    }),
  );
  const put = useCallback(
    (channel: ChannelView) => setChannels((known) => putInto(known, [channel])),
    [],
  );
  const clear = useCallback(
    (channelId: string) =>
      setChannels((known) =>
        known.map((one) =>
          one.id === channelId && one.unread ? { ...one, unread: 0 } : one,
        ),
      ),
    [],
  );

  useEffect(() => {
    const seen = () => {
      if (document.hidden) return watch.rest();
      setDay(today());
      watch.wake();
    };
    const online = () => watch.soon(true);
    const midnight = window.setInterval(() => setDay(today()), 60_000);
    seen();
    document.addEventListener("visibilitychange", seen);
    document.addEventListener("pointerdown", watch.touch);
    document.addEventListener("keydown", watch.touch);
    window.addEventListener("online", online);
    return () => {
      watch.rest();
      window.clearInterval(midnight);
      document.removeEventListener("visibilitychange", seen);
      document.removeEventListener("pointerdown", watch.touch);
      document.removeEventListener("keydown", watch.touch);
      window.removeEventListener("online", online);
    };
  }, [watch]);

  // A role given or a seat lost meanwhile counts at once.
  const mine = people.members.find((one) => one.userId === team.me.userId);
  const { userId } = team.me;
  const role = mine?.role ?? team.me.role;
  const seated = mine?.seated ?? team.me.seated;
  const me = useMemo(() => ({ userId, role, seated }), [userId, role, seated]);
  const hub = useMemo<Hub>(
    () => ({
      team: { ...team, me },
      owner: `${team.id}:${me.userId}`,
      channels,
      put,
      clear,
      watch,
      behind,
      over,
    }),
    [team, me, channels, put, clear, watch, behind, over],
  );
  const names = useMemo<Names>(
    () => ({ people: people.members, me: userId }),
    [people.members, userId],
  );
  const everyone = useMemo<People>(
    () => ({ ...people, names, me, day }),
    [people, names, me, day],
  );
  return (
    <HubContext value={hub}>
      <PeopleContext value={everyone}>{children}</PeopleContext>
    </HubContext>
  );
}
