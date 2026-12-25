import "server-only";
import { refuse, TASK_REFUSED } from "./api";
import type { Words } from "./channel-store";
import { MAX_OPEN_CHANNELS, type ChannelView } from "./channel-types";
import { addressees } from "./mentions";
import { canManage, type MemberView, type TeamView } from "./types";

// Shared by the channel routes: what they say when something does not go.

export const NO_CHANNEL = () =>
  refuse(404, "no_channel", "Diesen Kanal gibt es nicht mehr.");

export const NO_MESSAGE = () =>
  refuse(404, "no_message", "Diese Nachricht gibt es nicht mehr.");

const no_seat = TASK_REFUSED.no_seat;

/** The database refused a change to a channel. */
export const CHANNEL_REFUSED = {
  no_seat,
  name_taken: () =>
    refuse(
      409,
      "name_taken",
      "Einen offenen Kanal mit diesem Namen gibt es schon. Wähle einen anderen Namen.",
    ),
  too_many: () =>
    refuse(
      409,
      "too_many",
      `Mehr als ${MAX_OPEN_CHANNELS} offene Kanäle gehen nicht. Archiviere einen, den ihr nicht mehr braucht.`,
    ),
} as const;

/** The database refused a message. */
export const MESSAGE_REFUSED = {
  no_seat,
  no_channel: NO_CHANNEL,
  no_message: NO_MESSAGE,
  no_thread: () =>
    refuse(
      409,
      "no_thread",
      "Die Nachricht, auf die du antwortest, gibt es nicht mehr.",
    ),
  archived: () =>
    refuse(
      409,
      "archived",
      "Dieser Kanal ist archiviert. Alles bleibt lesbar, Neues kommt nicht mehr dazu.",
    ),
} as const;

/** There is no summary, and why. */
export const RECAP_REFUSED = {
  nothing: () =>
    refuse(409, "nothing_new", "Hier steht nichts mehr, was neu für dich ist."),
  refused: () =>
    refuse(
      429,
      "quota_exhausted",
      "Dein Kontingent ist aufgebraucht. Es füllt sich von selbst wieder auf, dann kannst du es noch einmal versuchen.",
    ),
  failed: () =>
    refuse(
      503,
      "no_answer",
      "Das hat gerade nicht geklappt. Versuch es gleich noch einmal.",
    ),
} as const;

/** A text with what follows from it: whom it is for, and what they read. */
export function wordsOf(
  body: string,
  from: {
    team: TeamView;
    members: MemberView[];
    channel: Pick<ChannelView, "name">;
  },
): Words {
  const { team, members, channel } = from;
  const to = addressees(body, members);
  const writer =
    members.find((one) => one.userId === team.me.userId)?.name ?? "Jemand";
  const everyone = to.everyone && canManage(team.me.role);
  return {
    body,
    named: to.named,
    everyone,
    asksAi: to.ai,
    notice: everyone
      ? `${writer} schreibt in „${channel.name}“ an alle`
      : `${writer} hat dich in „${channel.name}“ erwähnt`,
  };
}
