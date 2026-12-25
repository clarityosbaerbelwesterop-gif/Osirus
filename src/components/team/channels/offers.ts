import type { MessageView } from "@/lib/teams/channel-types";
import { canManage, type TeamView } from "@/lib/teams/types";

/** What a person can do with a message. */
export type Offer = "thread" | "task" | "edit" | "remove";

export type May = {
  /** The channel is open and the person has a seat. */
  write: boolean;
  /** The person has a seat: tasks can also be made in a closed channel. */
  work: boolean;
};

/** What its menu offers, in this order; without anything there is no menu. */
export function offersFor(
  message: MessageView,
  inThread: boolean,
  me: TeamView["me"],
  may: May,
): Offer[] {
  if (message.deleted || message.answer === "working") return [];
  const mine = message.authorId === me.userId;
  const said = message.answer === null || message.answer === "done";
  const offers: Record<Offer, boolean> = {
    thread: !inThread,
    task: may.work && said && !message.task,
    edit: may.write && mine && message.answer === null,
    remove: mine || canManage(me.role),
  };
  return (Object.keys(offers) as Offer[]).filter((offer) => offers[offer]);
}
