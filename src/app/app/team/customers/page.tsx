import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { CustomerList } from "@/components/team/customers/customer-list";
import { customerView } from "@/components/team/customers/views";
import { TeamFrame } from "@/components/team/team-frame";
import { requireProductSession } from "@/lib/product/session";
import { listAbsences } from "@/lib/teams/absence";
import { countCustomers, listCustomers } from "@/lib/teams/customers";
import { listMembers, teamOf } from "@/lib/teams/store";
import { canManage, canWork } from "@/lib/teams/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Kunden" };

/** The team's customers: companies and private customers. */
export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { identity } = await requireProductSession();
  const { userId } = identity;
  const team = await teamOf(userId);
  if (!team) redirect("/app/team" as Route);
  const view = customerView(await searchParams);
  const [members, absences, first, all, mine] = await Promise.all([
    listMembers(userId, team.id),
    listAbsences(userId, team.id),
    listCustomers(userId, team.id, { ...view, search: "", after: null }),
    countCustomers(userId, team.id, false),
    countCustomers(userId, team.id, true),
  ]);
  return (
    <TeamFrame team={team} current="customers">
      <CustomerList
        team={{ me: userId, members, absences }}
        first={first}
        counts={{ all, mine }}
        view={view}
        mayWork={canWork(team)}
        manages={canManage(team.me.role)}
      />
    </TeamFrame>
  );
}
