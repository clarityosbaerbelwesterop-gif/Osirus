import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { CustomerFiles } from "@/components/team/customers/customer-files";
import { TeamFrame } from "@/components/team/team-frame";
import { requireProductSession } from "@/lib/product/session";
import { listAbsences } from "@/lib/teams/absence";
import { listMembers, teamOf } from "@/lib/teams/store";
import { canManage, canWork } from "@/lib/teams/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Import und Export" };

/** Taking in a list of customers, and taking them along. */
export default async function CustomerFilesPage() {
  const { identity } = await requireProductSession();
  const { userId } = identity;
  const team = await teamOf(userId);
  if (!team) redirect("/app/team" as Route);
  // Nothing leads here for other members, and the routes refuse them.
  if (!canManage(team.me.role)) redirect("/app/team/customers" as Route);
  const [members, absences] = await Promise.all([
    listMembers(userId, team.id),
    listAbsences(userId, team.id),
  ]);
  return (
    <TeamFrame team={team} current="customers">
      <CustomerFiles
        team={{ me: userId, members, absences }}
        mayWork={canWork(team)}
      />
    </TeamFrame>
  );
}
