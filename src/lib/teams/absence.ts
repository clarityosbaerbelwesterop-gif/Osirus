import "server-only";
import { queryAs } from "../db/client";
import type {
  AbsenceView,
  AwayOutcome,
  Cover,
  CoveredTask,
  TaskState,
} from "./task-types";

// Who is away, until when, and what was done for them meanwhile. The rules
// live in the functions of migration 050 (go_away, come_back).

/** Say that one is away until (and including) a day. */
export async function goAway(
  userId: string,
  input: { until: string; cover: Cover; colleagueId: string | null },
): Promise<AwayOutcome> {
  const [row] = await queryAs<{ outcome: AwayOutcome }>(
    userId,
    "select osirus.go_away($1::date, $2, $3::uuid) as outcome",
    [input.until, input.cover, input.colleagueId],
  );
  return row!.outcome;
}

/** Back again. False when the person was not away. */
export async function comeBack(userId: string): Promise<boolean> {
  const [row] = await queryAs<{ back: boolean }>(
    userId,
    "select osirus.come_back() as back",
  );
  return Boolean(row?.back);
}

/** Everyone in the team who is away right now. */
export async function listAbsences(
  userId: string,
  teamId: string,
): Promise<AbsenceView[]> {
  const rows = await queryAs<{
    user_id: string;
    until: string;
    cover: Cover;
    cover_id: string | null;
  }>(
    userId,
    `select user_id, until::text as until, cover, cover_id
       from osirus.team_absences
      where team_id = $1::uuid and osirus.absence_lasts(until, ended_at)`,
    [teamId],
  );
  return rows.map((row) => ({
    userId: row.user_id,
    until: row.until,
    cover: row.cover,
    coverId: row.cover_id,
  }));
}

/**
 * What was done with the person's tasks while they were away, until they
 * have read it. A task that was taken up more than once is told by its last
 * time.
 */
export async function coveredTasks(userId: string): Promise<CoveredTask[]> {
  const rows = await queryAs<{
    task_id: string;
    title: string;
    state: TaskState;
    outcome: "waiting" | "working" | "reported" | "handed_over" | "failed";
    colleague_id: string | null;
  }>(
    userId,
    `select * from (
       select distinct on (c.task_id) c.task_id, t.title, t.state,
              c.state as outcome, a.cover_id as colleague_id,
              coalesce(c.finished_at, c.refused_at) as at
         from osirus.team_absences a
         join osirus.team_covers c on c.absence_id = a.id
         join osirus.team_tasks t on t.id = c.task_id
        where a.user_id = $1::uuid and a.seen_at is null
          and coalesce(c.finished_at, c.refused_at) is not null
        order by c.task_id, coalesce(c.finished_at, c.refused_at) desc
     ) done
     order by at
     limit 200`,
    [userId],
  );
  return rows.map((row) => ({
    taskId: row.task_id,
    title: row.title,
    state: row.state,
    outcome:
      row.outcome === "waiting" || row.outcome === "working"
        ? "refused"
        : row.outcome,
    colleagueId: row.outcome === "handed_over" ? row.colleague_id : null,
  }));
}

/** The person has read what was done; the absence they are in stays open. */
export async function markCoverSeen(userId: string): Promise<void> {
  await queryAs(
    userId,
    `update osirus.team_absences set seen_at = now()
      where user_id = $1::uuid and seen_at is null
        and not osirus.absence_lasts(until, ended_at)`,
    [userId],
  );
}
