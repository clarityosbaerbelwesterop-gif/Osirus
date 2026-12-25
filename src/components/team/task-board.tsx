import { Building2, ListChecks, MessageSquare, Sparkles } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import {
  LISTED_TASKS,
  PRIORITY_LABEL,
  STATE_LABEL,
  type AbsenceView,
  type TaskState,
  type TaskView,
} from "@/lib/teams/task-types";
import { canWork, type MemberView, type TeamView } from "@/lib/teams/types";
import { dueLabel, initials } from "@/lib/teams/words";
import { Badge } from "../ui/badge";
import { EmptyState } from "../ui/empty-state";
import { NewTask } from "./new-task";
import { TaskNotes } from "./task-notes";
import { TaskSign } from "./task-sign";
import { TaskTick } from "./task-tick";

/** Which tasks the page shows: one's own or everyone's, to do or done. */
export type BoardView = { all: boolean; done: boolean };

/** The view an address names; anything unknown is one's own open tasks. */
export const boardView = (query: {
  wer?: string | string[];
  stand?: string | string[];
}): BoardView => ({
  all: query.wer === "alle",
  done: query.stand === "erledigt",
});

const boardHref = ({ all, done }: BoardView) =>
  (all || done
    ? `/app/team?${[all && "wer=alle", done && "stand=erledigt"]
        .filter(Boolean)
        .join("&")}`
    : "/app/team") as Route;

const TO_DO: readonly TaskState[] = ["in_progress", "open", "blocked"];

/** The team's tasks by state, with the ways to add and to finish one. */
export function TaskBoard({
  team,
  members,
  absences,
  tasks,
  counts,
  view,
  now = new Date(),
}: {
  team: TeamView;
  members: MemberView[];
  absences: AbsenceView[];
  tasks: TaskView[];
  /** Tasks still to do, whichever are shown. */
  counts: { mine: number; all: number };
  view: BoardView;
  now?: Date;
}) {
  const mayWork = canWork(team);
  const groups = (view.done ? (["done"] as const) : TO_DO)
    .map((state) => ({
      state,
      tasks: tasks.filter((task) => task.state === state),
    }))
    .filter((group) => group.tasks.length);
  const person = (userId: string | null) => ({
    name: members.find((one) => one.userId === userId)?.name ?? null,
    away: absences.some((one) => one.userId === userId),
  });
  return (
    <section className="team-tasks" aria-labelledby="tasks-heading">
      <h2 id="tasks-heading" className="sr-only">
        Aufgaben
      </h2>
      <div className="team-tasks-bar">
        <nav className="team-switch" aria-label="Wessen Aufgaben">
          <Choice to={{ ...view, all: false }} on={!view.all}>
            Meine{view.done ? null : <Count of={counts.mine} />}
          </Choice>
          <Choice to={{ ...view, all: true }} on={view.all}>
            Alle{view.done ? null : <Count of={counts.all} />}
          </Choice>
        </nav>
        <nav className="team-switch" aria-label="Stand der Aufgaben">
          <Choice to={{ ...view, done: false }} on={!view.done}>
            Zu tun
          </Choice>
          <Choice to={{ ...view, done: true }} on={view.done}>
            Erledigt
          </Choice>
        </nav>
      </div>
      <TaskNotes>
        {mayWork ? (
          <NewTask
            me={team.me.userId}
            members={members}
            absences={absences}
            forMe={!view.all}
          />
        ) : null}
        {groups.map((group) => (
          <section
            key={group.state}
            className="stack"
            aria-labelledby={`tasks-${group.state}`}
          >
            <h3 id={`tasks-${group.state}`} className="team-subheading">
              {STATE_LABEL[group.state]}
              <Count of={group.tasks.length} />
            </h3>
            <ul className="item-list">
              {group.tasks.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  mayWork={mayWork}
                  assignee={view.all ? person(task.assigneeId) : null}
                  now={now}
                />
              ))}
            </ul>
          </section>
        ))}
        {tasks.length ? null : (
          <NothingHere
            view={view}
            mayWork={mayWork}
            others={counts.all - counts.mine}
          />
        )}
        {tasks.length === LISTED_TASKS ? (
          <p className="subtle">
            {view.done
              ? `Hier stehen die letzten ${LISTED_TASKS} erledigten Aufgaben.`
              : `Hier stehen die ${LISTED_TASKS} dringendsten Aufgaben.`}
          </p>
        ) : null}
      </TaskNotes>
    </section>
  );
}

const Count = ({ of }: { of: number }) => (
  <>
    {" "}
    <span className="team-count tabular">{of}</span>
  </>
);

function Choice({
  to,
  on,
  children,
}: {
  to: BoardView;
  on: boolean;
  children: ReactNode;
}) {
  return (
    <Link href={boardHref(to)} aria-current={on ? "page" : undefined}>
      {children}
    </Link>
  );
}

export function TaskRow({
  task,
  mayWork,
  assignee,
  now,
}: {
  task: TaskView;
  mayWork: boolean;
  /** Whose it is; null when every task shown is the reader's own. */
  assignee: { name: string | null; away: boolean } | null;
  now: Date;
}) {
  const due =
    task.dueOn && task.state !== "done" ? dueLabel(task.dueOn, now) : null;
  return (
    <li className="item team-task">
      {mayWork ? (
        <TaskTick task={task} />
      ) : (
        <span className="team-tick">
          <TaskSign state={task.state} />
        </span>
      )}
      <div className="item-body">
        <p className="item-title wrap-anywhere">
          <Link
            className="team-task-link"
            href={`/app/team/tasks/${task.id}` as Route}
          >
            {task.title}
          </Link>
        </p>
        <p className="item-meta team-task-meta">
          {task.priority === "urgent" || task.priority === "high" ? (
            <Badge tone={task.priority === "urgent" ? "danger" : "warning"}>
              {PRIORITY_LABEL[task.priority]}
            </Badge>
          ) : null}
          {task.reported ? (
            <Badge tone="accent" icon={Sparkles}>
              KI-Bericht
            </Badge>
          ) : null}
          {due ? (
            <span className={due.overdue ? "tone-danger" : undefined}>
              {due.text}
            </span>
          ) : null}
          {task.customer ? (
            <span className="team-fact wrap-anywhere">
              <Building2 size={13} aria-hidden="true" />
              {task.customer}
            </span>
          ) : null}
          {task.comments ? (
            <span className="team-fact">
              <MessageSquare size={13} aria-hidden="true" />
              {task.comments === 1
                ? "1 Kommentar"
                : `${task.comments} Kommentare`}
            </span>
          ) : null}
        </p>
      </div>
      {assignee ? (
        <p className="item-side team-task-person">
          {assignee.name ? (
            <>
              <span className="avatar team-avatar-sm" aria-hidden="true">
                {initials(assignee.name)}
              </span>
              <span className="wrap-anywhere">
                {assignee.name}
                {assignee.away ? (
                  <span className="subtle"> · abwesend</span>
                ) : null}
              </span>
            </>
          ) : (
            <span className="subtle">Noch niemand</span>
          )}
        </p>
      ) : null}
    </li>
  );
}

function NothingHere({
  view,
  mayWork,
  others,
}: {
  view: BoardView;
  mayWork: boolean;
  /** Open tasks that belong to somebody else, or to nobody yet. */
  others: number;
}) {
  const elsewhere = !view.done && !view.all && others > 0;
  return (
    <div className="card">
      <EmptyState
        icon={ListChecks}
        title={
          view.done
            ? "Noch nichts erledigt"
            : view.all
              ? "Keine offenen Aufgaben"
              : "Du hast keine offenen Aufgaben"
        }
        action={
          elsewhere ? (
            <Link
              className="btn btn-secondary btn-sm"
              href={boardHref({ all: true, done: false })}
            >
              Alle Aufgaben ansehen
            </Link>
          ) : undefined
        }
      >
        {view.done
          ? "Fertige Aufgaben sammeln sich hier."
          : elsewhere
            ? "Im Team gibt es noch welche."
            : mayWork
              ? "Leg eine an: was zu tun ist, wer sich kümmert und bis wann."
              : "Anlegen kannst du welche, sobald das Team aktiv ist."}
      </EmptyState>
    </div>
  );
}
