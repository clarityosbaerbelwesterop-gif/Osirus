import "server-only";
import { queryAs } from "../db/client";
import {
  LISTED_TASKS,
  type EditedField,
  type TaskDetail,
  type TaskEvent,
  type TaskEventKind,
  type TaskPriority,
  type TaskState,
  type TaskView,
} from "./task-types";

// A team's tasks. Every statement runs as the person who asks: the policies
// of migration 050 decide who reads and who works on a task, and a trigger
// there writes the history together with the change.

const iso = (value: string | Date) => new Date(value).toISOString();

const HISTORY_LIMIT = 300;

type Refused = { refused: "no_seat" | "no_member" | "no_customer" | "no_deal" };

/** Refused by the database: no seat, or nobody and nothing of this team. */
function refusal(error: unknown): Refused["refused"] | null {
  const { code, constraint } = (error ?? {}) as {
    code?: string;
    constraint?: string;
  };
  if (code === "42501") return "no_seat";
  if (code !== "23503") return null;
  if (constraint === "team_tasks_assignee_fkey") return "no_member";
  if (constraint === "team_tasks_customer_fkey") return "no_customer";
  if (constraint === "team_tasks_deal_fkey") return "no_deal";
  return null;
}

export async function listTasks(
  userId: string,
  teamId: string,
  filter: { assigneeId?: string; customerId?: string; done: boolean },
): Promise<TaskView[]> {
  const rows = await queryAs<{
    id: string;
    title: string;
    state: TaskState;
    priority: TaskPriority;
    due_on: string | null;
    assignee_id: string | null;
    updated_at: string | Date;
    comments: number;
    reported: boolean;
    customer: string | null;
  }>(
    userId,
    `select t.id, t.title, t.state, t.priority, t.due_on::text as due_on,
            t.assignee_id, t.updated_at,
            (select count(*)::int from osirus.team_task_events e
              where e.task_id = t.id and e.kind = 'comment') as comments,
            exists (select 1 from osirus.team_task_events e
              where e.task_id = t.id and e.kind = 'report') as reported,
            k.name as customer
       from osirus.team_tasks t
       left join osirus.team_customers k on k.id = t.customer_id
      where t.team_id = $1::uuid
        and ($2::uuid is null or t.assignee_id = $2::uuid)
        and (t.state = 'done') = $3::boolean
        and ($4::uuid is null or t.customer_id = $4::uuid)
      order by case when $3::boolean then t.updated_at end desc nulls last,
               array_position(array['urgent', 'high', 'normal', 'low'],
                              t.priority),
               t.due_on nulls last, t.created_at, t.id
      limit ${LISTED_TASKS}`,
    [teamId, filter.assigneeId ?? null, filter.done, filter.customerId ?? null],
  );
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    state: row.state,
    priority: row.priority,
    dueOn: row.due_on,
    assigneeId: row.assignee_id,
    updatedAt: iso(row.updated_at),
    comments: row.comments,
    reported: row.reported,
    customer: row.customer,
  }));
}

/** How many tasks are still to do: the person's own, and the team's. */
export async function countOpenTasks(userId: string, teamId: string) {
  const [row] = await queryAs<{ mine: number; all: number }>(
    userId,
    `select count(*) filter (where assignee_id = $2::uuid)::int as mine,
            count(*)::int as all
       from osirus.team_tasks
      where team_id = $1::uuid and state <> 'done'`,
    [teamId, userId],
  );
  return row ?? { mine: 0, all: 0 };
}

export async function loadTask(
  userId: string,
  teamId: string,
  taskId: string,
): Promise<{ task: TaskDetail; history: TaskEvent[] } | null> {
  const [[row], history] = await Promise.all([
    queryAs<{
      id: string;
      title: string;
      detail: string;
      state: TaskState;
      priority: TaskPriority;
      due_on: string | null;
      assignee_id: string | null;
      created_by: string | null;
      created_at: string | Date;
      updated_at: string | Date;
      covering: boolean;
      customer_id: string | null;
      customer_name: string | null;
      deal_id: string | null;
      deal_title: string | null;
    }>(
      userId,
      `select t.id, t.title, t.detail, t.state, t.priority,
              t.due_on::text as due_on, t.assignee_id, t.created_by,
              t.created_at, t.updated_at,
              exists (
                select 1 from osirus.team_covers c
                  join osirus.team_absences a on a.id = c.absence_id
                 where c.task_id = t.id and a.user_id = t.assignee_id
                   and c.state in ('waiting', 'working')
                   and c.refused_at is null
                   and osirus.absence_lasts(a.until, a.ended_at)
              ) as covering,
              t.customer_id, k.name as customer_name, t.deal_id,
              d.title as deal_title
         from osirus.team_tasks t
         left join osirus.team_customers k on k.id = t.customer_id
         left join osirus.team_deals d on d.id = t.deal_id
        where t.id = $1::uuid and t.team_id = $2::uuid`,
      [taskId, teamId],
    ),
    taskHistory((text, params) => queryAs(userId, text, params), taskId),
  ]);
  if (!row) return null;
  return {
    task: {
      id: row.id,
      title: row.title,
      detail: row.detail,
      state: row.state,
      priority: row.priority,
      dueOn: row.due_on,
      assigneeId: row.assignee_id,
      createdBy: row.created_by,
      createdAt: iso(row.created_at),
      updatedAt: iso(row.updated_at),
      covering: row.covering,
      about:
        row.customer_id !== null && row.customer_name !== null
          ? {
              customerId: row.customer_id,
              customerName: row.customer_name,
              dealId: row.deal_id,
              dealTitle: row.deal_title,
            }
          : null,
    },
    history,
  };
}

/** The latest entries of a task's history, oldest first. */
export async function taskHistory(
  query: <T>(text: string, params: unknown[]) => Promise<T[]>,
  taskId: string,
): Promise<TaskEvent[]> {
  const rows = await query<{
    id: string;
    kind: TaskEventKind;
    actor_kind: "person" | "ai";
    actor_id: string | null;
    actor_name: string | null;
    from_id: string | null;
    from_name: string | null;
    to_id: string | null;
    to_name: string | null;
    from_state: TaskState | null;
    to_state: TaskState | null;
    fields: EditedField[] | null;
    body: string | null;
    created_at: string | Date;
  }>("select * from osirus.team_task_history($1::uuid)", [taskId]);
  return rows.slice(-HISTORY_LIMIT).map((row) => ({
    id: row.id,
    kind: row.kind,
    byAi: row.actor_kind === "ai",
    actor: { id: row.actor_id, name: row.actor_name },
    from: { id: row.from_id, name: row.from_name },
    to: { id: row.to_id, name: row.to_name },
    fromState: row.from_state,
    toState: row.to_state,
    fields: row.fields ?? [],
    body: row.body,
    createdAt: iso(row.created_at),
  }));
}

export type TaskInput = {
  title: string;
  detail: string;
  priority: TaskPriority;
  dueOn: string | null;
  assigneeId: string | null;
  about?: { customerId: string; dealId: string | null } | null;
};

export async function createTask(
  userId: string,
  teamId: string,
  input: TaskInput,
): Promise<{ id: string } | Refused> {
  try {
    const [row] = await queryAs<{ id: string }>(
      userId,
      `insert into osirus.team_tasks
         (team_id, title, detail, priority, due_on, assignee_id, created_by,
          customer_id, deal_id)
       values ($1::uuid, $2, $3, $4, $5::date, $6::uuid, $7::uuid, $8::uuid,
               $9::uuid)
       returning id`,
      [
        teamId,
        input.title,
        input.detail,
        input.priority,
        input.dueOn,
        input.assigneeId,
        userId,
        input.about?.customerId ?? null,
        input.about?.dealId ?? null,
      ],
    );
    return { id: row!.id };
  } catch (error) {
    const refused = refusal(error);
    if (!refused) throw error;
    return { refused };
  }
}

const COLUMN = {
  title: "title",
  detail: "detail",
  state: "state",
  priority: "priority",
  dueOn: "due_on",
  assigneeId: "assignee_id",
  customerId: "customer_id",
  dealId: "deal_id",
} as const;

type Column = keyof typeof COLUMN;

const CAST: Partial<Record<Column, string>> = {
  dueOn: "::date",
  assigneeId: "::uuid",
  customerId: "::uuid",
  dealId: "::uuid",
};

export type TaskChange = Partial<TaskInput & { state: TaskState }>;

/**
 * Change a task. Tells whom it belonged to before, so the caller knows
 * whether it changed hands; null when there is no such task for the person.
 */
export async function changeTask(
  userId: string,
  teamId: string,
  taskId: string,
  { about, ...change }: TaskChange,
): Promise<
  | { title: string; assigneeId: string | null; before: string | null }
  | Refused
  | null
> {
  const values: Partial<Record<Column, string | null>> = {
    ...change,
    ...(about !== undefined && {
      customerId: about?.customerId ?? null,
      dealId: about?.dealId ?? null,
    }),
  };
  const columns = (Object.keys(COLUMN) as Column[]).filter(
    (key) => values[key] !== undefined,
  );
  if (!columns.length) return null;
  try {
    const [row] = await queryAs<{
      title: string;
      assignee_id: string | null;
      before: string | null;
    }>(
      userId,
      `with former as (
         select id, assignee_id from osirus.team_tasks
          where id = $1::uuid and team_id = $2::uuid
       )
       update osirus.team_tasks t
          set ${columns
            .map(
              (key, index) =>
                `${COLUMN[key]} = $${index + 3}${CAST[key] ?? ""}`,
            )
            .join(", ")}
         from former
        where t.id = former.id
        returning t.title, t.assignee_id, former.assignee_id as before`,
      [taskId, teamId, ...columns.map((key) => values[key] ?? null)],
    );
    return row
      ? {
          title: row.title,
          assigneeId: row.assignee_id,
          before: row.before,
        }
      : null;
  } catch (error) {
    const refused = refusal(error);
    if (!refused) throw error;
    return { refused };
  }
}

/** Write a comment; tells who should hear of it, or null without the task. */
export async function commentTask(
  userId: string,
  teamId: string,
  taskId: string,
  body: string,
): Promise<{ id: string; title: string; concerns: string[] } | null> {
  const [row] = await queryAs<{
    id: string;
    title: string;
    assignee_id: string | null;
    created_by: string | null;
  }>(
    userId,
    `with task as (
       select id, team_id, title, assignee_id, created_by
         from osirus.team_tasks
        where id = $1::uuid and team_id = $2::uuid
     ), entry as (
       insert into osirus.team_task_events
         (team_id, task_id, kind, actor_id, body)
       select team_id, id, 'comment', $3::uuid, $4 from task
       returning id
     )
     select entry.id, task.title, task.assignee_id,
            -- Whoever created it may have left the team since.
            (select m.user_id from osirus.team_members m
              where m.team_id = task.team_id and m.user_id = task.created_by)
              as created_by
       from entry, task`,
    [taskId, teamId, userId, body],
  );
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    concerns: [
      ...new Set(
        [row.assignee_id, row.created_by].filter(
          (person): person is string => person !== null && person !== userId,
        ),
      ),
    ],
  };
}

/** Delete a task with its history: admins, and whoever created it. */
export async function deleteTask(
  userId: string,
  teamId: string,
  taskId: string,
) {
  const rows = await queryAs<{ id: string }>(
    userId,
    `delete from osirus.team_tasks
      where id = $1::uuid and team_id = $2::uuid returning id`,
    [taskId, teamId],
  );
  return rows.length > 0;
}
