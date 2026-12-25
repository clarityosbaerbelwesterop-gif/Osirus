import type { AbsenceView, TaskState } from "./task-types";
import type { MemberView, TeamView } from "./types";
import { canManage } from "./types";

// A team's channels and what is written in them, for the server and the
// browser. No server imports.

/** The longest texts the database takes (migration 053). */
export const CHANNEL_LIMITS = {
  name: 60,
  purpose: 200,
  message: 8_000,
  answer: 20_000,
  search: 200,
} as const;

/** The most open channels a team can have (migration 053). */
export const MAX_OPEN_CHANNELS = 100;

/** Unread messages are counted up to here; beyond, the number says "99+". */
export const UNREAD_COUNTED = 100;

export type ChannelView = {
  id: string;
  name: string;
  /** What it is for, in a sentence. */
  purpose: string;
  /** The one every team has from its first day; it stays as it is. */
  general: boolean;
  createdBy: string | null;
  archived: boolean;
  /** What others wrote and this person has not read, threads included. */
  unread: number;
  /** Unread messages that mention this person. */
  mentions: number;
};

/** Who may rename a channel, archive it and open it again. */
export const mayChangeChannel = (
  channel: Pick<ChannelView, "general" | "createdBy">,
  me: TeamView["me"],
) =>
  !channel.general && (channel.createdBy === me.userId || canManage(me.role));

export type AnswerState =
  | "working"
  | "done"
  /** By whoever asked. */
  | "stopped"
  /** Their budget was used up; told to nobody but them. */
  | "refused"
  | "failed";

export type MessageView = {
  id: string;
  channelId: string;
  /** The message this one answers. */
  threadId: string | null;
  /** Its place in the channel, and what "read up to here" counts in. */
  position: number;
  /** Higher with every change; of two versions the higher one counts. */
  changed: number;
  /** Nobody any more when the account was deleted. For an answer: who asked. */
  authorId: string | null;
  /** Set when the AI wrote it. */
  answer: AnswerState | null;
  body: string;
  /** Written to everyone in the team. */
  everyone: boolean;
  /** The writer's own key, to find a message again that is on its way. */
  key: string | null;
  createdAt: string;
  edited: boolean;
  deleted: boolean;
  /** What stands in its thread; null while nobody has answered. */
  thread: ThreadView | null;
  /** The task that was made from it. */
  task: {
    id: string;
    title: string;
    state: TaskState;
    assigneeId: string | null;
  } | null;
};

export type ThreadView = {
  /** Answers that can be read; deleted ones and those on the way are not. */
  answers: number;
  /** The newest one's position; 0 while there is none. */
  last: number;
  lastAt: string | null;
  /** The AI is writing one right now. */
  working: boolean;
  /** The newest entry is an answer of the AI that did not come. */
  unanswered: boolean;
};

/** Everyone in the team and who of them is away. */
export type PeopleView = { members: MemberView[]; absences: AbsenceView[] };

/** What stands around every channel. */
export type ChannelsView = {
  /** The team's clock when this was read. */
  rev: number;
  channels: ChannelView[];
  people: PeopleView;
};

/** Part of a channel or a thread, oldest first. */
export type PageView = {
  messages: MessageView[];
  /** There is more before the first one, or after the last. */
  earlier: boolean;
  later: boolean;
};

/** A channel as it opens. */
export type RoomView = PageView & {
  channelId: string;
  /** The team's clock when this was read; changes are asked for from here. */
  rev: number;
  /** Up to here this person had read the channel. */
  readTo: number;
  /** They were away when some of what is new to them was written. */
  wasAway: boolean;
  /** Messages with something new for them in the thread, on this page or not. */
  answered: MessageView[];
  /** The message a link leads to; "gone" when there is none. */
  target: { id: string; threadId: string | null } | "gone" | null;
};

/** What is new since a number. */
export type ChangesView = {
  /** The team the number belongs to. */
  teamId: string;
  rev: number;
  /** Too much happened, or the page is older than its team: start again. */
  reset: boolean;
  /** Of the channel that is open. */
  messages: MessageView[];
  /** The channels something happened in, with fresh numbers. */
  channels: ChannelView[];
  /** Only when somebody came, went or is away. */
  people: PeopleView | null;
};

/** What somebody has missed in a channel, as the AI tells it. */
export type RecapView = {
  text: string;
  /** So many messages it has read, and that there were more. */
  read: number;
  more: boolean;
};

export type SearchHit = {
  id: string;
  channelId: string;
  threadId: string | null;
  position: number;
  authorId: string | null;
  byAi: boolean;
  createdAt: string;
  /** A piece of the message around the found words. */
  excerpt: { text: string; found: boolean }[];
};
