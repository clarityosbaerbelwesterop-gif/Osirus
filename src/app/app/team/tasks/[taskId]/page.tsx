import { ListChecks } from "lucide-react";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { cache } from "react";
import { TaskPage } from "@/components/team/task-page";
import { TeamFrame } from "@/components/team/team-frame";
import { EmptyState } from "@/components/ui/empty-state";
import { isUuid } from "@/lib/gateway/threads";
import { requireProductSession } from "@/lib/product/session";
import { listAbsences } from "@/lib/teams/absence";
import { isClosed } from "@/lib/teams/customer-types";
import { customerDeals } from "@/lib/teams/deals";
import { listMembers, teamOf } from "@/lib/teams/store";
import { loadTask } from "@/lib/teams/tasks";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ taskId: string }> };

/** The task as the person may see it, once per request. */
const load = cache(async (taskId: string) => {
  const { identity } = await requireProductSession();
  const team = await teamOf(identity.userId);
  const found =
    team && isUuid(taskId)
      ? await loadTask(identity.userId, team.id, taskId)
      : null;
  return { userId: identity.userId, team, found };
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { found } = await load((await params).taskId);
  return { title: found?.task.title ?? "Aufgabe" };
}

export default async function TeamTaskPage({ params }: Props) {
  const { userId, team, found } = await load((await params).taskId);
  if (!team) redirect("/app/team" as Route);
  if (!found)
    return (
      <TeamFrame team={team} current="tasks">
        <div className="card">
          <EmptyState
            icon={ListChecks}
            title="Diese Aufgabe gibt es nicht mehr"
            action={
              <Link
                className="btn btn-secondary btn-sm"
                href={"/app/team" as Route}
              >
                Zu den Aufgaben
              </Link>
            }
          >
            Sie wurde gelöscht, oder sie gehört nicht zu deinem Team.
          </EmptyState>
        </div>
      </TeamFrame>
    );
  const about = found.task.about;
  const [members, absences, deals] = await Promise.all([
    listMembers(userId, team.id),
    listAbsences(userId, team.id),
    about ? customerDeals(userId, team.id, about.customerId) : [],
  ]);
  return (
    <TeamFrame team={team} current="tasks">
      <TaskPage
        team={team}
        members={members}
        absences={absences}
        task={found.task}
        // Settled ones are no longer offered, unless the task is about one.
        deals={deals
          .filter((deal) => !isClosed(deal.phase) || deal.id === about?.dealId)
          .map(({ id, title }) => ({ id, title }))}
        history={found.history}
      />
    </TeamFrame>
  );
}
