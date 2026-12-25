import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { DealBoard } from "@/components/team/customers/deal-board";
import { customerView } from "@/components/team/customers/views";
import { TeamFrame } from "@/components/team/team-frame";
import { requireProductSession } from "@/lib/product/session";
import { listAbsences } from "@/lib/teams/absence";
import { dealTotals, listDeals } from "@/lib/teams/deals";
import { listMembers, teamOf } from "@/lib/teams/store";
import { canWork } from "@/lib/teams/types";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Vorgänge" };

/** Every deal of the team by its phase. */
export default async function DealsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { identity } = await requireProductSession();
  const { userId } = identity;
  const team = await teamOf(userId);
  if (!team) redirect("/app/team" as Route);
  const { mine } = customerView(await searchParams);
  const [members, absences, deals, totals] = await Promise.all([
    listMembers(userId, team.id),
    listAbsences(userId, team.id),
    listDeals(userId, team.id, { mine }),
    dealTotals(userId, team.id, mine),
  ]);
  // Only asked when there is nothing to show: is there anything at all?
  const others =
    mine && !deals.length
      ? Object.values(await dealTotals(userId, team.id, false)).some(
          (phase) => phase.count,
        )
      : false;
  return (
    <TeamFrame team={team} current="customers">
      <DealBoard
        key={String(mine)}
        team={{ me: userId, members, absences }}
        deals={deals}
        totals={totals}
        others={others}
        mine={mine}
        mayWork={canWork(team)}
        now={new Date()}
      />
    </TeamFrame>
  );
}
