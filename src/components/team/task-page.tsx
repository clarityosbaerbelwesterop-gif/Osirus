import { ArrowLeft } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type {
  AbsenceView,
  TaskDetail,
  TaskEvent,
} from "@/lib/teams/task-types";
import {
  canManage,
  canWork,
  type MemberView,
  type TeamView,
} from "@/lib/teams/types";
import { dayLabel, dueLabel, whenLabel } from "@/lib/teams/words";
import { CommentForm } from "./comment-form";
import { CoverNote } from "./cover-note";
import { DeleteTask } from "./delete-task";
import { TaskFields } from "./task-fields";
import { TaskHistory } from "./task-history";
import { TaskText } from "./task-text";

/** One task: what it is, how it stands, and everything that happened to it. */
export function TaskPage({
  team,
  members,
  absences,
  task,
  history,
  now = new Date(),
}: {
  team: TeamView;
  members: MemberView[];
  absences: AbsenceView[];
  task: TaskDetail;
  history: TaskEvent[];
  now?: Date;
}) {
  const mayWork = canWork(team);
  const me = team.me.userId;
  const open = task.state !== "done";
  const due = task.dueOn && open ? dueLabel(task.dueOn, now) : null;
  const creator = history.find((event) => event.kind === "created")?.actor.name;
  const assignee = members.find((one) => one.userId === task.assigneeId);
  return (
    <>
      <p>
        <Link className="team-back" href={"/app/team" as Route}>
          <ArrowLeft size={14} aria-hidden="true" />
          Zu den Aufgaben
        </Link>
      </p>
      <div className="team-task-page">
        <section className="card settings-group" aria-labelledby="task-heading">
          <TaskText task={task} mayWork={mayWork} />
        </section>
        <section
          className="card settings-group team-task-side"
          aria-label="Stand der Aufgabe"
        >
          <TaskFields
            me={me}
            members={members}
            absences={absences}
            task={task}
            mayWork={mayWork}
          />
          <dl className="team-facts">
            <div>
              <dt>Termin</dt>
              <dd className={due?.overdue ? "tone-danger" : undefined}>
                {due?.text ??
                  (task.dueOn ? dayLabel(task.dueOn, now) : "Kein Datum")}
              </dd>
            </div>
            <div>
              <dt>Angelegt</dt>
              <dd className="wrap-anywhere">
                {creator ? `${creator}, ` : ""}
                {whenLabel(task.createdAt, now)}
              </dd>
            </div>
            {task.message ? (
              <div>
                <dt>Anlass</dt>
                <dd className="wrap-anywhere">
                  <Link
                    href={
                      `/app/team/channels/${task.message.channelId}?nachricht=${task.message.id}` as Route
                    }
                  >
                    {`Nachricht in „${task.message.channelName}“`}
                  </Link>
                </dd>
              </div>
            ) : null}
          </dl>
          {canManage(team.me.role) || task.createdBy === me ? (
            <DeleteTask id={task.id} title={task.title} />
          ) : null}
        </section>
        <section
          className="card settings-group"
          aria-labelledby="history-heading"
        >
          <h3 id="history-heading" className="team-subheading">
            Verlauf
          </h3>
          <TaskHistory history={history} now={now} />
          {task.covering && assignee ? (
            <CoverNote name={assignee.name} />
          ) : null}
          {mayWork ? <CommentForm id={task.id} /> : null}
        </section>
      </div>
    </>
  );
}
