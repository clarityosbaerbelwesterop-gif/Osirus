import type { Route } from "next";
import Link from "next/link";
import type { MessageView } from "@/lib/teams/channel-types";
import { personName } from "@/lib/teams/channel-words";
import { STATE_LABEL } from "@/lib/teams/task-types";
import { TaskSign } from "../task-sign";
import { usePeople } from "./hub";

/** The task that was made from a message, and how it stands. */
export function TaskLine({ task }: { task: NonNullable<MessageView["task"]> }) {
  const { members } = usePeople();
  const { id, title, state, assigneeId } = task;
  return (
    <Link className="channel-task" href={`/app/team/tasks/${id}` as Route}>
      <TaskSign state={state} size={16} />
      <span className="wrap-anywhere">{`Aufgabe: ${title}`}</span>
      <span className="subtle">
        {STATE_LABEL[state]}
        {assigneeId ? `, ${personName(assigneeId, members)}` : ""}
      </span>
    </Link>
  );
}
