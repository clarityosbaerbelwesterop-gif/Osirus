import type { AbsenceView, TaskState } from "./task-types";
import type { MemberView } from "./types";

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
  /** What stands in its thread; null without answers. */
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
  answers: number;
  /** The newest answer's position; 0 while there is none. */
  last: number;
  lastAt: string | null;
  /** The AI is writing one right now. */
  working: boolean;
};

/** Everyone in the team and who of them is away. */
export type PeopleView = { members: MemberView[]; absences: AbsenceView[] };
