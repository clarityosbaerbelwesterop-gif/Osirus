import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { AcceptInvitation } from "@/components/team/accept-invitation";
import { AwayStatus } from "@/components/team/away-status";
import { boardView, TaskBoard } from "@/components/team/task-board";
import { TeamFrame } from "@/components/team/team-frame";
import { TeamStart } from "@/components/team/team-start";
import { isTeamPlan } from "@/lib/billing/config";
import { requireProductSession } from "@/lib/product/session";
import { coveredTasks, listAbsences } from "@/lib/teams/absence";
import { teamPlansOffered } from "@/lib/teams/order";
import { listMembers, previewInvitation, teamOf } from "@/lib/teams/store";
import { countOpenTasks, listTasks } from "@/lib/teams/tasks";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Team" };

/**
 * The team hub: the team's tasks. Without a team: what the hub is, and the
 * way in. With ?code= an invitation is shown first; opening the link never
 * joins by itself.
 */
export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<{
    code?: string | string[];
    plan?: string | string[];
    wer?: string | string[];
    stand?: string | string[];
  }>;
}) {
  const { identity } = await requireProductSession();
  const { userId } = identity;
  const query = await searchParams;
  const code = typeof query.code === "string" ? query.code.slice(0, 300) : null;
  const [team, preview] = await Promise.all([
    teamOf(userId),
    code === null ? null : previewInvitation(userId, code),
  ]);
  const invitation =
    code !== null && preview ? (
      <AcceptInvitation code={code} preview={preview} />
    ) : null;
  // Chosen on the pricing page: booked once there is a team, by its lead.
  const plan = isTeamPlan(query.plan) ? query.plan : null;
  if (!team)
    return (
      <TeamStart
        offered={await teamPlansOffered(userId)}
        invitation={invitation}
        plan={plan}
      />
    );
  if (invitation) return <TeamFrame team={team}>{invitation}</TeamFrame>;
  if (plan && team.me.role === "owner")
    redirect(`/app/team/plan?plan=${plan}` as Route);

  const view = boardView(query);
  const [members, absences, covered, counts, tasks] = await Promise.all([
    listMembers(userId, team.id),
    listAbsences(userId, team.id),
    coveredTasks(userId),
    countOpenTasks(userId, team.id),
    listTasks(userId, team.id, {
      assigneeId: view.all ? undefined : userId,
      done: view.done,
    }),
  ]);
  return (
    <TeamFrame team={team} current="tasks">
      <AwayStatus
        members={members}
        absence={absences.find((one) => one.userId === userId)}
        covered={covered}
      />
      <TaskBoard
        team={team}
        members={members}
        absences={absences}
        tasks={tasks}
        counts={counts}
        view={view}
      />
    </TeamFrame>
  );
}
