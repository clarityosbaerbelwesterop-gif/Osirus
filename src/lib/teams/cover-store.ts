import "server-only";
import type { ProductIdentity } from "../auth/bootstrap";
import { querySystem } from "../db/client";
import { coverCustomer, type CoverCustomer } from "./cover-customer";
import { taskHistory } from "./tasks";
import type { TaskEvent, TaskPriority, TaskState } from "./task-types";

// The AI standing in for absent members: which tasks are due, taking one,
// and saying how it went. All of it runs as the system, because nobody is
// there to ask for it; the rules are in the functions of migration 050.

/** The absences with a task to take up now: one member's, or everyone's. */
export async function dueCovers(memberId: string | null): Promise<string[]> {
  const rows = await querySystem<{ absence: string }>(
    "select absence from osirus.due_covers($1::uuid)",
    [memberId],
  );
  return rows.map((row) => row.absence);
}

export type CoverClaim =
  | { kind: "none" }
  /** Another worker is on a task of this member. */
  | { kind: "busy"; seconds: number }
  /** Two workers took this task and never came back. */
  | { kind: "spent"; taskId: string; attempt: number }
  | { kind: "claimed"; taskId: string; attempt: number };

export async function claimCover(absenceId: string): Promise<CoverClaim> {
  const [row] = await querySystem<{
    outcome: "none" | "busy" | "spent" | "claimed";
    task: string | null;
    attempt: number;
    seconds: number;
  }>("select * from osirus.claim_cover($1::uuid)", [absenceId]);
  if (!row || row.outcome === "none") return { kind: "none" };
  if (row.outcome === "busy") return { kind: "busy", seconds: row.seconds };
  return { kind: row.outcome, taskId: row.task!, attempt: row.attempt };
}

/** Everything the AI is told about a task it stands in for. */
export type CoverWork = {
  /** Whose budget or own key the call runs on. */
  identity: ProductIdentity;
  teamName: string;
  member: { name: string; jobTitle: string | null };
  /** The last day away. */
  until: string;
  /** Who gets the task after this, when it is handed over. */
  colleague: string | null;
  task: {
    title: string;
    detail: string;
    state: TaskState;
    priority: TaskPriority;
    dueOn: string | null;
  };
  history: TaskEvent[];
  /** Whom the task is about, if it is about a customer. */
  customer?: CoverCustomer | null;
};

export async function loadCoverWork(
  absenceId: string,
  taskId: string,
): Promise<CoverWork | null> {
  const [[row], history, customer] = await Promise.all([
    querySystem<{
      user_id: string;
      organization_id: string;
      workspace_id: string;
      team_name: string;
      member_name: string | null;
      job_title: string | null;
      until: string;
      colleague: string | null;
      hands_over: boolean;
      title: string;
      detail: string;
      state: TaskState;
      priority: TaskPriority;
      due_on: string | null;
    }>(
      `select a.user_id, home.organization_id, home.workspace_id,
              team.name as team_name, me.display_name as member_name,
              me.job_title, a.until::text as until,
              colleague.display_name as colleague,
              a.cover_id is not null as hands_over,
              t.title, t.detail, t.state, t.priority, t.due_on::text as due_on
         from osirus.team_absences a
         join osirus.teams team on team.id = a.team_id
         join osirus.team_tasks t on t.team_id = a.team_id and t.id = $2::uuid
         join lateral (
           select organization_id, workspace_id
             from osirus.workspace_memberships
            where user_id = a.user_id order by created_at limit 1
         ) home on true
         join osirus.team_roster(a.team_id) me on me.user_id = a.user_id
         left join osirus.team_roster(a.team_id) colleague
                on colleague.user_id = a.cover_id
        where a.id = $1::uuid`,
      [absenceId, taskId],
    ),
    taskHistory(querySystem, taskId),
    coverCustomer(taskId),
  ]);
  if (!row) return null;
  return {
    identity: {
      userId: row.user_id,
      organizationId: row.organization_id,
      workspaceId: row.workspace_id,
      workspaceName: "",
    },
    teamName: row.team_name,
    member: {
      name: row.member_name ?? "das Mitglied",
      jobTitle: row.job_title,
    },
    until: row.until,
    colleague: row.hands_over ? (row.colleague ?? "jemand anderes") : null,
    task: {
      title: row.title,
      detail: row.detail,
      state: row.state,
      priority: row.priority,
      dueOn: row.due_on,
    },
    history,
    customer,
  };
}

export type CoverResult =
  | { kind: "report"; report: string }
  /** The member's budget is used up until then. */
  | { kind: "refused"; again: Date }
  | { kind: "failed" }
  /** This attempt got nowhere; one more then. */
  | { kind: "again"; again: Date };

export type CoverEnd =
  | "reported"
  | "handed_over"
  | "waiting"
  | "failed"
  /** The claim had ended; nothing was written. */
  | "lost";

/** Say how a claimed task went; the notice goes to whoever takes it over. */
export async function finishCover(
  claim: { absenceId: string; taskId: string; attempt: number },
  result: CoverResult,
  notice: { title: string; body: string } = { title: "", body: "" },
): Promise<CoverEnd> {
  const [row] = await querySystem<{ ended: CoverEnd }>(
    `select osirus.finish_cover($1::uuid, $2::uuid, $3::int, $4, $5,
                                $6::timestamptz, $7, $8) as ended`,
    [
      claim.absenceId,
      claim.taskId,
      claim.attempt,
      result.kind,
      result.kind === "report" ? result.report : null,
      "again" in result ? result.again.toISOString() : null,
      notice.title,
      notice.body,
    ],
  );
  return row?.ended ?? "lost";
}
